/** @vitest-environment jsdom */
import { Blob as NodeBlob } from "node:buffer";
import { Terminal as HeadlessTerminal } from "@xterm/headless";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { DEFAULT_TERMINAL_INPUT_MODE_STATE } from "@getpaseo/protocol/terminal-input-mode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalFile } from "../file-paste";
import {
  encodeTerminalOutput as bytes,
  TerminalEmulatorRuntime,
  type TerminalClipboard,
  type TerminalEmulatorRuntimeCallbacks,
  type TerminalResizeEvent,
} from "./terminal-emulator-runtime";

// Keep xterm's parser, UTF-8 state, modes, input events and grid. The browser renderer
// boundary lets the test deliver one submitted write at a time, including a late commit.
interface Submission {
  data: Uint8Array | string;
  cols: number;
  rows: number;
  commit?: () => void;
}
class FitSurface {
  terminal?: ControlledTerminal;
  fit() {
    const terminal = this.terminal;
    if (!terminal) throw new Error("Fit without a terminal");
    const { cols, rows } = terminal.measured;
    terminal.resize(cols, rows);
  }
  dispose() {
    this.terminal = undefined;
  }
}
class GraphicsSurface {
  loseContext = () => {};
  onContextLoss(listener: () => void) {
    this.loseContext = listener;
  }
  dispose = vi.fn();
}
class ImageSurface {
  dispose = vi.fn();
}
class SearchSurface {
  report = (_result: { resultIndex: number; resultCount: number }) => {};
  onDidChangeResults(listener: typeof this.report) {
    this.report = listener;
  }
  findNext = vi.fn();
  findPrevious = vi.fn();
  dispose = vi.fn();
}
const terminals: ControlledTerminal[] = [];
class ControlledTerminal extends HeadlessTerminal {
  readonly element = document.createElement("div");
  readonly textarea = document.createElement("textarea");
  readonly viewport = document.createElement("div");
  readonly screen = document.createElement("div");
  readonly submissions: Submission[] = [];
  readonly refresh = vi.fn<(first: number, last: number) => void>();
  readonly linkDisposed = vi.fn();
  readonly focus = vi.fn(() => this.textarea.focus());
  readonly blur = vi.fn(() => this.textarea.blur());
  readonly searches: SearchSurface[] = [];
  graphics?: GraphicsSurface;
  image?: ImageSurface;
  selection?: { start: { x: number; y: number }; end: { x: number; y: number } };
  measured = { cols: 80, rows: 24 };
  failNextResize = false;
  rejectNextWrite = false;
  private listener?: (event: KeyboardEvent) => boolean;
  private parsed = 0;
  constructor() {
    super({ allowProposedApi: true, cols: 80, rows: 24, scrollback: 100 });
    terminals.push(this);
  }
  loadAddon(addon: unknown) {
    if (addon instanceof UnicodeGraphemesAddon || addon instanceof Unicode11Addon)
      super.loadAddon(addon);
    if (addon instanceof FitSurface) addon.terminal = this;
    if (addon instanceof GraphicsSurface) this.graphics = addon;
    if (addon instanceof ImageSurface) this.image = addon;
    if (addon instanceof SearchSurface) this.searches.push(addon);
  }
  open(host: HTMLElement) {
    this.element.className = "xterm";
    this.viewport.className = "xterm-viewport";
    this.viewport.style.overflowY = "scroll";
    this.screen.className = "xterm-screen";
    this.element.append(this.textarea, this.screen, this.viewport);
    host.append(this.element);
    this.textarea.addEventListener("keydown", (event) => {
      this.listener?.(event);
    });
  }
  registerLinkProvider() {
    return { dispose: this.linkDisposed };
  }
  attachCustomKeyEventHandler(listener: (event: KeyboardEvent) => boolean) {
    this.listener = listener;
  }
  key(key: string, modifiers: KeyboardEventInit = {}) {
    const event = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key,
      ...modifiers,
    });
    this.textarea.dispatchEvent(event);
    return event.defaultPrevented;
  }
  getSelectionPosition() {
    return this.selection;
  }
  hasSelection() {
    return Boolean(this.selection);
  }
  paste(data: string) {
    this.input(data, true);
  }
  resize(cols: number, rows: number) {
    if (this.failNextResize) {
      this.failNextResize = false;
      throw new Error("Grid unavailable");
    }
    super.resize(cols, rows);
  }
  write(data: string | Uint8Array, commit?: () => void) {
    if (this.rejectNextWrite) {
      this.rejectNextWrite = false;
      throw new Error("Parser rejected write");
    }
    this.submissions.push({ data, cols: this.cols, rows: this.rows, commit });
  }
  async parseNext() {
    const submission = this.submissions[this.parsed++];
    if (!submission) throw new Error("No queued parser turn");
    const done = Promise.withResolvers<void>();
    super.write(submission.data, () => {
      submission.commit?.();
      done.resolve();
    });
    await vi.advanceTimersByTimeAsync(1);
    await done.promise;
  }
  line(index: number) {
    return this.buffer.active.getLine(index)?.translateToString(true);
  }
}
vi.mock("@xterm/xterm", () => ({
  get Terminal() {
    return ControlledTerminal;
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  get FitAddon() {
    return FitSurface;
  },
}));
vi.mock("@xterm/addon-webgl", () => ({
  get WebglAddon() {
    return GraphicsSurface;
  },
}));
vi.mock("@xterm/addon-image", () => ({
  get ImageAddon() {
    return ImageSurface;
  },
}));
vi.mock("@xterm/addon-search", () => ({
  get SearchAddon() {
    return SearchSurface;
  },
}));

class LayoutObserver {
  static readonly callbacks = new Map<Element, () => void>();
  constructor(private readonly notify: () => void) {}
  observe(element: Element) {
    LayoutObserver.callbacks.set(element, this.notify);
  }
  disconnect() {
    for (const [element, callback] of LayoutObserver.callbacks) {
      if (callback === this.notify) LayoutObserver.callbacks.delete(element);
    }
  }
  static deliver(element: Element) {
    const notify = LayoutObserver.callbacks.get(element);
    if (!notify) throw new Error("Resize target is not observed");
    notify();
  }
}
const runtimes: TerminalEmulatorRuntime[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", LayoutObserver);
});
afterEach(() => {
  for (const runtime of runtimes.splice(0).toReversed()) runtime.unmount();
  terminals.length = 0;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mount(
  options: {
    isMac?: boolean;
    clipboard?: TerminalClipboard;
    callbacks?: TerminalEmulatorRuntimeCallbacks;
  } = {},
) {
  const parent = document.createElement("div");
  const root = document.createElement("div");
  const host = document.createElement("div");
  const size = { width: 800, height: 480 };
  parent.style.overflow = "auto";
  Object.defineProperties(root, {
    offsetWidth: { get: () => size.width },
    offsetHeight: { get: () => size.height },
  });
  parent.append(root);
  root.append(host);
  document.body.append(parent);
  const runtime = new TerminalEmulatorRuntime({ isMac: options.isMac ?? false }, options.clipboard);
  runtimes.push(runtime);
  const input = vi.fn<(text: string) => void>();
  const mode = vi.fn<NonNullable<TerminalEmulatorRuntimeCallbacks["onInputModeChange"]>>();
  const resized = vi.fn<(event: TerminalResizeEvent) => void>();
  runtime.setCallbacks({
    callbacks: { onInput: input, onResize: resized, onInputModeChange: mode, ...options.callbacks },
  });
  function open() {
    runtime.mount({ root, host, scrollback: 100, theme: { background: "#123456" } });
    const terminal = terminals.at(-1);
    if (!terminal) throw new Error("No xterm surface");
    return terminal;
  }
  const terminal = open();
  // Complete the mount's retry sequence before simulating user resizes.
  vi.advanceTimersByTime(2100);
  resized.mockClear();
  terminal.refresh.mockClear();
  return { terminal, runtime, input, mode, resized, parent, root, host, size, open };
}
function begin(runtime: TerminalEmulatorRuntime) {
  runtime.replay({ type: "begin", rows: 6, cols: 36, retainedHistoryLines: 4 });
}
function chunk(runtime: TerminalEmulatorRuntime, data: Uint8Array) {
  runtime.replay({ type: "data", data });
}

describe("emulator parser and browser surface lifetime", () => {
  it("keeps capture dimensions across split UTF-8 and CSI, then folds passive and forced resize requests into the fit before live bytes", async () => {
    const { runtime, terminal, input, mode, resized, root } = mount();
    const committed = vi.fn();
    const encoded = bytes("hello 界");
    const first = encoded.slice(0, -1);
    const second = new Uint8Array([...encoded.slice(-1), ...bytes("\x1b[?20")]);
    const third = bytes("04h\x1b[?1h");
    begin(runtime);
    chunk(runtime, first);
    chunk(runtime, second);
    chunk(runtime, third);
    terminal.measured = { cols: 90, rows: 27 };
    LayoutObserver.deliver(root);
    runtime.resize({ shouldClaim: true, forceClaim: true });
    runtime.replay({ type: "end" });
    runtime.write({ data: bytes("\r\nlive"), onCommitted: committed });
    expect(terminal.submissions.map((s) => s.data)).toEqual([new Uint8Array([27, 99])]);
    await terminal.parseNext();
    await terminal.parseNext();
    expect(terminal.line(0)).toBe("hello ");
    terminal.measured = { cols: 108, rows: 31 };
    runtime.setFont({ fontSize: 16 });
    window.dispatchEvent(new Event("resize"));
    await terminal.parseNext();
    expect(terminal.line(0)).toBe("hello 界");
    expect(terminal.submissions.map((s) => s.data)).toEqual([
      new Uint8Array([27, 99]),
      first,
      second,
      third,
    ]);
    expect(terminal.submissions.map(({ cols, rows }) => [cols, rows])).toEqual([
      [36, 6],
      [36, 6],
      [36, 6],
      [36, 6],
    ]);
    expect(resized).toHaveBeenCalledTimes(0);
    expect(mode.mock.calls).toEqual([
      [{ ...DEFAULT_TERMINAL_INPUT_MODE_STATE, bracketedPaste: true, applicationCursorKeys: true }],
    ]);
    terminal.input("generated", false);
    expect(input).toHaveBeenCalledTimes(0);
    await terminal.parseNext();
    expect(resized.mock.calls).toEqual([
      [{ cols: 108, rows: 31, shouldClaim: true, forceClaim: true }],
    ]);
    expect(terminal.submissions[4]).toMatchObject({ data: bytes("\r\nlive"), cols: 108, rows: 31 });
    expect(committed).toHaveBeenCalledTimes(0);
    expect(terminal.modes.bracketedPasteMode).toBe(true);
    expect(terminal.modes.applicationCursorKeysMode).toBe(true);
    await terminal.parseNext();
    expect(committed).toHaveBeenCalledTimes(1);
    expect(terminal.line(1)).toBe("live");
    terminal.input("ok", true);
    expect(input.mock.calls).toEqual([["ok"]]);
  });

  it("clears an interrupted replay after its current chunk and releases geometry before the next burst", async () => {
    const { runtime, terminal, resized, mode, host } = mount();
    const order: string[] = [];
    begin(runtime);
    chunk(runtime, bytes("aborted\x1b[?2004h"));
    await terminal.parseNext();
    terminal.measured = { cols: 120, rows: 38 };
    LayoutObserver.deliver(host);
    runtime.clear({
      onCommitted: () => {
        order.push(`clear:${terminal.cols}x${terminal.rows}`);
      },
    });
    runtime.write({
      data: bytes("new"),
      onCommitted: () => {
        order.push("new");
      },
    });
    runtime.write({
      data: bytes(" output"),
      onCommitted: () => {
        order.push("output");
      },
    });
    expect(terminal.submissions).toHaveLength(2);
    expect(order).toEqual([]);
    await terminal.parseNext();
    expect(order).toEqual(["clear:120x38"]);
    expect(resized.mock.calls).toEqual([
      [{ cols: 120, rows: 38, shouldClaim: false, forceClaim: false }],
    ]);
    expect(terminal.submissions.slice(2).map((s) => s.data)).toEqual([
      bytes("new"),
      bytes(" output"),
    ]);
    expect(mode.mock.calls).toEqual([
      [{ ...DEFAULT_TERMINAL_INPUT_MODE_STATE, bracketedPaste: true }],
      [DEFAULT_TERMINAL_INPUT_MODE_STATE],
    ]);
    await terminal.parseNext();
    await terminal.parseNext();
    expect(terminal.line(0)).toBe("new output");
    expect(order).toEqual(["clear:120x38", "new", "output"]);
  });

  it("drops a queued fit on replacement, releases credits exactly once and does not pass its forced claim to the next renderer", async () => {
    const { runtime, terminal, open, resized, root } = mount();
    const flushed = vi.fn();
    begin(runtime);
    runtime.resize({ shouldClaim: true, forceClaim: true });
    runtime.replay({ type: "end" });
    runtime.write({ data: bytes("obsolete"), onCommitted: flushed });
    const release = terminal.submissions[0].commit;
    if (!release) throw new Error("Replay requires a commit callback");
    release();
    const next = open();
    expect(flushed).toHaveBeenCalledTimes(1);
    expect(terminal.linkDisposed).toHaveBeenCalledTimes(1);
    expect(resized.mock.calls).toEqual([
      [{ rows: 24, cols: 80, shouldClaim: false, forceClaim: false }],
    ]);
    next.measured = { cols: 96, rows: 30 };
    release();
    await Promise.resolve();
    expect(next.submissions).toEqual([]);
    expect(resized).toHaveBeenCalledTimes(1);
    LayoutObserver.deliver(root);
    expect(resized).toHaveBeenLastCalledWith({
      cols: 96,
      rows: 30,
      shouldClaim: false,
      forceClaim: false,
    });
    runtime.write({ data: bytes("fresh") });
    await next.parseNext();
    expect(next.line(0)).toBe("fresh");
    expect(flushed).toHaveBeenCalledTimes(1);
  });

  it("recovers from a rejected capture resize and a throwing replay write without leaving input suppressed", async () => {
    const { runtime, terminal, input, resized } = mount();
    terminal.failNextResize = true;
    begin(runtime);
    expect(terminal.submissions).toEqual([]);
    terminal.rejectNextWrite = true;
    chunk(runtime, bytes("lost"));
    terminal.input("typed", true);
    expect(input.mock.calls).toEqual([["typed"]]);
    chunk(runtime, bytes("restored"));
    terminal.measured = { cols: 85, rows: 21 };
    runtime.replay({ type: "end" });
    runtime.write({ data: bytes("!") });
    await terminal.parseNext();
    expect(resized.mock.calls).toEqual([
      [{ cols: 85, rows: 21, shouldClaim: false, forceClaim: false }],
    ]);
    await terminal.parseNext();
    expect(terminal.line(0)).toBe("restored!");
    expect(terminal.submissions.map((s) => s.data)).toEqual([bytes("restored"), bytes("!")]);
  });

  it("routes Mac editing during a replay dispatch but leaves composition alone and consumes pending modifiers once", async () => {
    const key = vi.fn();
    const consumed = vi.fn();
    const find = vi.fn();
    const { runtime, terminal, input } = mount({
      isMac: true,
      callbacks: { onFindRequest: find, onTerminalKey: key, onPendingModifiersConsumed: consumed },
    });
    begin(runtime);
    expect(terminal.key("ArrowLeft", { metaKey: true })).toBe(true);
    terminal.input("parser response", false);
    runtime.paste("not ready");
    expect(input.mock.calls).toEqual([["\x01"]]);
    runtime.setPendingModifiers({ pendingModifiers: { ctrl: true, alt: false, shift: false } });
    expect(terminal.key("f", { metaKey: true })).toBe(true);
    expect(find).toHaveBeenCalledTimes(1);
    expect(terminal.key("a", { isComposing: true })).toBe(false);
    expect(terminal.key("Shift")).toBe(false);
    expect(terminal.key("Left", { altKey: true, shiftKey: true })).toBe(true);
    expect(key.mock.calls).toEqual([
      [{ key: "ArrowLeft", ctrl: true, shift: true, alt: true, meta: false }],
    ]);
    expect(consumed).toHaveBeenCalledTimes(1);
    runtime.setPendingModifiers({ pendingModifiers: { ctrl: false, alt: false, shift: false } });
    chunk(runtime, bytes("\x1b[>1u"));
    runtime.replay({ type: "end" });
    await terminal.parseNext();
    expect(terminal.key("Enter", { shiftKey: true })).toBe(true);
    expect(key).toHaveBeenLastCalledWith({
      key: "Enter",
      ctrl: false,
      alt: false,
      shift: true,
      meta: false,
    });
    await terminal.parseNext();
    runtime.paste("ready");
    expect(input.mock.calls).toEqual([["\x01"], ["ready"]]);
    expect(consumed).toHaveBeenCalledTimes(1);
  });

  it("keeps the inspected line anchored across parser turns, moves a covering find widget and drops the marker on a new search", async () => {
    const result = vi.fn();
    const { runtime, terminal } = mount({ callbacks: { onFindResult: result } });
    const grid = {
      top: 20,
      left: 30,
      right: 830,
      height: 480,
      width: 800,
      bottom: 500,
      x: 30,
      y: 20,
      toJSON: () => ({}),
    };
    terminal.element.getBoundingClientRect = () => grid;
    terminal.screen.getBoundingClientRect = () => grid;
    runtime.write({ data: bytes("row\r\n".repeat(30)) });
    await terminal.parseNext();
    const inspected = terminal.buffer.active.viewportY;
    expect(inspected).toBe(7);
    const search = terminal.searches[0];
    runtime.find.setWidgetSize({ width: 120, height: 45 });
    runtime.find.search("row");
    terminal.selection = { start: { x: 3, y: inspected }, end: { x: 4, y: inspected + 1 } };
    search.report({ resultIndex: 3, resultCount: 20_000 });
    expect(result).toHaveBeenLastCalledWith({
      resultIndex: 3,
      resultCount: 20_000,
      limited: true,
      placement: "bottom",
    });
    runtime.write({ data: bytes("a\r\n") });
    runtime.write({ data: bytes("b\r\n") });
    expect(terminal.submissions).toHaveLength(3);
    expect(terminal.markers.map((marker) => marker.line)).toEqual([inspected]);
    await terminal.parseNext();
    expect(terminal.buffer.active.viewportY).toBe(inspected);
    expect(terminal.markers.map((marker) => marker.line)).toEqual([inspected]);
    runtime.find.search("row", "next");
    expect(terminal.markers).toHaveLength(0);
    expect(search.findNext).toHaveBeenCalledWith(
      "row",
      expect.objectContaining({ incremental: false, regex: false }),
    );
    await terminal.parseNext();
    terminal.selection = { start: { x: 2, y: inspected }, end: { x: 5, y: inspected } };
    runtime.find.setWidgetSize({ width: 100, height: 40 });
    expect(result).toHaveBeenLastCalledWith({
      resultIndex: 3,
      resultCount: 20_000,
      limited: true,
      placement: "top",
    });
    runtime.find.clear();
    expect(search.dispose).toHaveBeenCalledTimes(1);
    expect(result).toHaveBeenLastCalledWith({
      resultIndex: -1,
      resultCount: 0,
      limited: false,
      placement: "top",
    });
    runtime.find.search("new query");
    expect(terminal.searches[1].findPrevious).toHaveBeenCalledWith(
      "new query",
      expect.objectContaining({ incremental: true }),
    );
  });

  it("orders clipboard gestures immediately and resolves image, text and denied reads independently", async () => {
    // JSDOM Blob lacks arrayBuffer(); use the offline platform implementation.
    vi.stubGlobal("Blob", NodeBlob);
    const first = Promise.withResolvers<string>();
    const files: Promise<TerminalFile | null>[] = [];
    const getType = vi.fn(
      async () => new Blob([new Uint8Array([1, 2, 255])], { type: "image/jpeg" }),
    );
    const read = vi
      .fn<TerminalClipboard["read"]>()
      .mockResolvedValueOnce([{ types: ["text/html", "image/jpeg"], getType }])
      .mockRejectedValueOnce(new Error("read denied"));
    const readText = vi
      .fn<TerminalClipboard["readText"]>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce("plain")
      .mockRejectedValueOnce(new Error("no text"));
    const { terminal, input } = mount({
      clipboard: { read, readText, writeText: async () => {} },
      callbacks: {
        onFilePaste: (file) => {
          files.push(file);
        },
      },
    });
    expect(terminal.key("v", { ctrlKey: true })).toBe(true);
    expect(terminal.key("v", { ctrlKey: true })).toBe(true);
    expect(files).toHaveLength(2);
    await expect(files[1]).resolves.toBeNull();
    expect(input.mock.calls).toEqual([["plain"]]);
    expect(read).toHaveBeenCalledTimes(0);
    first.resolve("");
    await expect(files[0]).resolves.toEqual({
      fileName: "clipboard.jpg",
      mimeType: "image/jpeg",
      bytes: new Uint8Array([1, 2, 255]),
    });
    expect(getType).toHaveBeenCalledWith("image/jpeg");
    expect(terminal.key("v", { ctrlKey: true })).toBe(true);
    await expect(files[2]).resolves.toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
    expect(input.mock.calls).toEqual([["plain"]]);
  });

  it("refits passively on graphics loss, preserves manual keyboard policy until focus and restores browser listeners on dispose", () => {
    const { runtime, terminal, resized, root, host, parent, size } = mount();
    expect(new Set(LayoutObserver.callbacks.keys())).toEqual(new Set([root, host]));
    expect(parent.style.overflow).toBe("hidden");
    expect(terminal.viewport.style.overflowY).toBe("auto");
    runtime.suppressAutomaticKeyboard();
    expect(terminal.textarea.getAttribute("virtualkeyboardpolicy")).toBe("manual");
    runtime.focus({ forceRefocus: true });
    expect(document.activeElement).toBe(terminal.textarea);
    expect(terminal.textarea.getAttribute("virtualkeyboardpolicy")).toBeNull();
    expect(terminal.blur).toHaveBeenCalledTimes(1);
    runtime.blur();
    expect(terminal.blur).toHaveBeenCalledTimes(2);
    vi.advanceTimersToNextFrame();
    const focusFit = { rows: 24, cols: 80, shouldClaim: false, forceClaim: false };
    expect(resized.mock.calls).toEqual([[focusFit], [focusFit]]);
    resized.mockClear();
    const graphics = terminal.graphics;
    const image = terminal.image;
    if (!graphics || !image) throw new Error("Renderer was not activated");
    terminal.measured = { cols: 82, rows: 26 };
    graphics.loseContext();
    expect(graphics.dispose).toHaveBeenCalledTimes(1);
    expect(image.dispose).toHaveBeenCalledTimes(1);
    expect(resized.mock.calls).toEqual([
      [{ rows: 26, cols: 82, shouldClaim: false, forceClaim: false }],
    ]);
    size.width = 0;
    terminal.measured = { cols: 100, rows: 32 };
    LayoutObserver.deliver(root);
    expect(terminal.cols).toBe(82);
    size.width = 1000;
    LayoutObserver.deliver(root);
    expect(terminal.cols).toBe(100);
    expect(terminal.refresh).toHaveBeenLastCalledWith(0, 31);
    runtime.setCharacterWidths({ widths: "legacy" });
    expect(terminal.unicode.activeVersion).toBe("11");
    runtime.setCharacterWidths({ widths: "graphemes" });
    expect(terminal.unicode.activeVersion).toBe("15-graphemes");
    runtime.unmount();
    expect(parent.style.overflow).toBe("auto");
    expect(terminal.viewport.style.overflowY).toBe("scroll");
    expect(LayoutObserver.callbacks.size).toBe(0);
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(5000);
    expect(resized).toHaveBeenCalledTimes(2);
    expect(graphics.dispose).toHaveBeenCalledTimes(1);
  });
});
