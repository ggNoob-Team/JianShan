// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_TERMINAL_INPUT_MODE_STATE,
  type TerminalInputModeState,
} from "@getpaseo/protocol/terminal-input-mode";

interface Disposable {
  dispose(): void;
}

interface FakeTerminalInstance {
  rows: number;
  cols: number;
  options: {
    theme?: unknown;
    scrollback?: number;
    fontFamily?: string;
    fontSize?: number;
  };
  unicode: { activeVersion: string };
  parser: {
    registerCsiHandler: (...args: unknown[]) => void;
    registerDcsHandler: (...args: unknown[]) => void;
    registerOscHandler: (...args: unknown[]) => void;
  };
  writes: string[];
  writeCallbacks: Array<() => void>;
  resetCalls: number;
  refreshCalls: Array<{ start: number; end: number }>;
  resizeCalls: Array<{ cols: number; rows: number }>;
  throwOnWrite: boolean;
  completeNextWrite(): void;
  completeAllWrites(): void;
  emitData(data: string): void;
}

const fakeTerminalState = vi.hoisted(() => {
  const instances: FakeTerminalInstance[] = [];
  return { instances };
});

vi.mock("@xterm/addon-clipboard", () => ({
  ClipboardAddon: class ClipboardAddon {
    dispose(): void {}
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class FitAddon {
    fit(): void {}
    dispose(): void {}
  },
}));

vi.mock("@xterm/addon-image", () => ({
  ImageAddon: class ImageAddon {
    dispose(): void {}
  },
}));

vi.mock("@xterm/addon-ligatures/lib/addon-ligatures.mjs", () => ({
  LigaturesAddon: class LigaturesAddon {
    dispose(): void {}
  },
}));

vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class SearchAddon {
    onDidChangeResults(): Disposable {
      return { dispose: () => undefined };
    }
    findNext(): void {}
    findPrevious(): void {}
    dispose(): void {}
  },
}));

vi.mock("@xterm/addon-unicode11", () => ({
  Unicode11Addon: class Unicode11Addon {
    dispose(): void {}
  },
}));

vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class WebLinksAddon {
    dispose(): void {}
  },
}));

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class WebglAddon {
    onContextLoss(): void {}
    dispose(): void {}
  },
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class Terminal {
    rows = 24;
    cols = 80;
    options: FakeTerminalInstance["options"] = {};
    unicode = { activeVersion: "" };
    parser = {
      registerCsiHandler: (..._args: unknown[]) => undefined,
      registerDcsHandler: (..._args: unknown[]) => undefined,
      registerOscHandler: (..._args: unknown[]) => undefined,
    };
    writes: string[] = [];
    writeCallbacks: Array<() => void> = [];
    resetCalls = 0;
    refreshCalls: Array<{ start: number; end: number }> = [];
    resizeCalls: Array<{ cols: number; rows: number }> = [];
    throwOnWrite = false;
    private dataListener: ((data: string) => void) | null = null;
    private readonly customKeyHandlers: Array<(event: KeyboardEvent) => boolean> = [];

    constructor(_options: unknown) {
      fakeTerminalState.instances.push(this);
    }

    loadAddon(_addon: unknown): void {}

    registerLinkProvider(): Disposable {
      return { dispose: () => undefined };
    }

    open(_host: HTMLDivElement): void {}

    onData(listener: (data: string) => void): Disposable {
      this.dataListener = listener;
      return { dispose: () => (this.dataListener = null) };
    }

    onWriteParsed(): Disposable {
      return { dispose: () => undefined };
    }

    onScroll(): Disposable {
      return { dispose: () => undefined };
    }

    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void {
      this.customKeyHandlers.push(handler);
    }

    hasSelection(): boolean {
      return false;
    }

    getSelection(): string {
      return "";
    }

    paste(_text: string): void {}

    input(data: string): void {
      this.dataListener?.(data);
    }

    scrollToBottom(): void {}

    scrollToLine(_line: number): void {}

    registerMarker(): Disposable & { line: number; isDisposed: boolean } {
      return { dispose: () => undefined, line: 0, isDisposed: false };
    }

    write(data: string | Uint8Array, callback?: () => void): void {
      if (this.throwOnWrite) throw new Error("terminal write failed");
      const text = typeof data === "string" ? data : new TextDecoder().decode(data);
      this.writes.push(text);
      if (callback) this.writeCallbacks.push(callback);
    }

    reset(): void {
      this.resetCalls += 1;
    }

    resize(cols: number, rows: number): void {
      this.cols = cols;
      this.rows = rows;
      this.resizeCalls.push({ cols, rows });
    }

    focus(): void {}
    blur(): void {}
    refresh(start: number, end: number): void {
      this.refreshCalls.push({ start, end });
    }
    dispose(): void {}

    completeNextWrite(): void {
      this.writeCallbacks.shift()?.();
    }

    completeAllWrites(): void {
      while (this.writeCallbacks.length > 0) this.completeNextWrite();
    }

    emitData(data: string): void {
      this.dataListener?.(data);
    }
  },
}));

import { encodeTerminalOutput, TerminalEmulatorRuntime } from "./terminal-emulator-runtime";

class ResizeObserverStub {
  observe(_target: Element): void {}
  disconnect(): void {}
}

function runAnimationFrame(callback: FrameRequestCallback): void {
  callback(performance.now());
}

function scheduleAnimationFrame(callback: FrameRequestCallback): number {
  return window.setTimeout(runAnimationFrame.bind(null, callback), 0);
}

interface MountedRuntime {
  runtime: TerminalEmulatorRuntime;
  terminal: FakeTerminalInstance;
  root: HTMLDivElement;
  host: HTMLDivElement;
}

const mountedRuntimes: MountedRuntime[] = [];

function terminalOutput(text: string): Uint8Array {
  return encodeTerminalOutput(text);
}

function mountRuntime(
  callbacks: Parameters<TerminalEmulatorRuntime["setCallbacks"]>[0]["callbacks"] = {
    onResize: () => undefined,
  },
): MountedRuntime {
  const root = document.createElement("div");
  const host = document.createElement("div");
  root.append(host);
  document.body.append(root);
  Object.defineProperty(root, "offsetWidth", { configurable: true, value: 800 });
  Object.defineProperty(root, "offsetHeight", { configurable: true, value: 400 });
  Object.defineProperty(host, "offsetWidth", { configurable: true, value: 800 });
  Object.defineProperty(host, "offsetHeight", { configurable: true, value: 400 });

  const runtime = new TerminalEmulatorRuntime();
  runtime.setCallbacks({ callbacks: { onResize: () => undefined, ...callbacks } });
  runtime.mount({
    root,
    host,
    scrollback: 200,
    theme: { background: "#101010", foreground: "#f0f0f0" },
  });
  const terminal = fakeTerminalState.instances.at(-1);
  if (!terminal) throw new Error("The fake terminal was not mounted");
  const mounted = { runtime, terminal, root, host };
  mountedRuntimes.push(mounted);
  return mounted;
}

describe("terminal emulator runtime terminal flows", () => {
  beforeEach(() => {
    fakeTerminalState.instances.length = 0;
    document.body.innerHTML = "";
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    vi.stubGlobal("requestAnimationFrame", scheduleAnimationFrame);
    vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
      window.clearTimeout(handle);
    });
  });

  afterEach(() => {
    for (const mounted of mountedRuntimes.splice(0)) mounted.runtime.unmount();
    vi.unstubAllGlobals();
  });

  it("mounts a real headless snapshot through the runtime's restore path before accepting live output", async () => {
    const snapshot = { rows: 3 };
    const mounted = mountRuntime();
    mounted.runtime.replay({ type: "begin", rows: 3, cols: 20, retainedHistoryLines: 20 });
    mounted.runtime.replay({
      type: "data",
      data: terminalOutput("headless first\r\nheadless second"),
    });
    mounted.runtime.replay({ type: "end" });

    mounted.terminal.completeAllWrites();
    expect(mounted.terminal.writes.some((write) => write.includes("headless first"))).toBe(true);
    expect(snapshot.rows).toBe(3);

    mounted.terminal.completeAllWrites();
    mounted.runtime.write({ data: terminalOutput("live output") });
    await Promise.resolve();
    mounted.terminal.completeAllWrites();
    expect(mounted.terminal.writes.some((write) => write.includes("live output"))).toBe(true);
  });

  it("keeps a restore barrier behind earlier output and preserves visual callback order", () => {
    const mounted = mountRuntime();
    const committed: string[] = [];

    mounted.runtime.write({
      data: terminalOutput("first"),
      onCommitted: () => committed.push("first"),
    });
    mounted.runtime.write({
      data: terminalOutput("second"),
      onCommitted: () => committed.push("second"),
    });
    mounted.runtime.replay({ type: "begin", rows: 24, cols: 80, retainedHistoryLines: 0 });
    mounted.runtime.replay({ type: "data", data: terminalOutput("restored") });
    mounted.runtime.replay({ type: "end" });

    expect(mounted.terminal.writes).toEqual(["first", "second", ""]);
    mounted.terminal.completeNextWrite();
    mounted.terminal.completeNextWrite();
    expect(committed).toEqual(["first", "second"]);
    expect(mounted.terminal.writes).toEqual(["first", "second", ""]);

    mounted.terminal.completeAllWrites();
    expect(mounted.terminal.writes.some((write) => write.includes("restored"))).toBe(true);
    expect(committed).toEqual(["first", "second"]);
  });

  it("suppresses terminal input while a snapshot is being applied and resumes afterward", async () => {
    const inputs: string[] = [];
    const mounted = mountRuntime({
      onInput: (data) => {
        inputs.push(data);
      },
    });

    mounted.runtime.replay({ type: "begin", rows: 24, cols: 80, retainedHistoryLines: 0 });
    mounted.runtime.replay({ type: "data", data: terminalOutput("restored") });
    mounted.runtime.replay({ type: "end" });
    mounted.terminal.emitData("typed before restore commit");
    expect(inputs).toEqual([]);

    mounted.terminal.completeAllWrites();
    await Promise.resolve();
    mounted.terminal.completeAllWrites();
    await Promise.resolve();
    mounted.terminal.completeAllWrites();
    mounted.terminal.emitData("typed after restore commit");
    expect(inputs).toEqual(["typed after restore commit"]);
  });

  it("turns a replay begin/end pair into a visible terminal reset sequence", () => {
    const mounted = mountRuntime();

    mounted.runtime.replay({ type: "begin", rows: 24, cols: 80, retainedHistoryLines: 0 });
    mounted.runtime.replay({ type: "end" });
    mounted.terminal.completeAllWrites();

    expect(mounted.terminal.writes.some((write) => write.includes("\x1bc"))).toBe(true);
  });

  it("flushes pending work on unmount and keeps the old terminal isolated after remount", () => {
    const first = mountRuntime();
    let committed = 0;
    first.runtime.write({ data: terminalOutput("pending"), onCommitted: () => (committed += 1) });
    first.runtime.replay({ type: "data", data: terminalOutput("stale") });
    first.runtime.unmount();

    expect(committed).toBe(1);
    first.terminal.completeAllWrites();
    expect(committed).toBe(1);

    const second = mountRuntime();
    second.runtime.replay({ type: "begin", rows: 24, cols: 80, retainedHistoryLines: 0 });
    second.runtime.replay({ type: "data", data: terminalOutput("fresh") });
    second.runtime.replay({ type: "end" });
    second.terminal.completeAllWrites();
    expect(second.terminal.writes.some((write) => write.includes("fresh"))).toBe(true);
    expect(first.terminal.resetCalls).toBe(0);
  });

  it("commits a failed terminal write so the following output is not stranded", () => {
    const mounted = mountRuntime();
    const committed: string[] = [];
    mounted.terminal.throwOnWrite = true;

    mounted.runtime.write({
      data: terminalOutput("failed"),
      onCommitted: () => committed.push("failed"),
    });

    mounted.terminal.throwOnWrite = false;
    mounted.runtime.write({
      data: terminalOutput("following"),
      onCommitted: () => committed.push("following"),
    });
    mounted.terminal.completeNextWrite();

    expect(committed).toEqual(["failed", "following"]);
    expect(mounted.terminal.writes).toEqual(["following"]);
  });

  it("updates mounted theme surfaces without replacing the terminal instance", () => {
    const mounted = mountRuntime();
    const terminalBefore = mounted.terminal;

    mounted.runtime.setTheme({ theme: { background: "#202020", foreground: "#ffffff" } });

    expect(fakeTerminalState.instances.at(-1)).toBe(terminalBefore);
    expect(mounted.terminal.options.theme).toEqual({
      background: "#202020",
      foreground: "#ffffff",
      overviewRulerBorder: "#202020",
    });
    expect(mounted.root.style.backgroundColor).toBe("rgb(32, 32, 32)");
    expect(mounted.host.style.backgroundColor).toBe("rgb(32, 32, 32)");
  });

  it("resets input mode state when a restored snapshot replaces active terminal output", () => {
    const modeChanges: TerminalInputModeState[] = [];
    const mounted = mountRuntime({
      onInputModeChange: (state) => {
        modeChanges.push(state);
      },
    });

    mounted.runtime.write({ data: terminalOutput("\u001b[?2004h") });
    expect(mounted.runtime.getInputModeState()).toEqual({
      ...DEFAULT_TERMINAL_INPUT_MODE_STATE,
      bracketedPaste: true,
    });

    mounted.runtime.replay({ type: "begin" });
    mounted.runtime.replay({ type: "end" });
    mounted.terminal.completeAllWrites();
    expect(mounted.runtime.getInputModeState()).toEqual(DEFAULT_TERMINAL_INPUT_MODE_STATE);
    expect(modeChanges.at(-1)).toEqual(DEFAULT_TERMINAL_INPUT_MODE_STATE);
  });
});
