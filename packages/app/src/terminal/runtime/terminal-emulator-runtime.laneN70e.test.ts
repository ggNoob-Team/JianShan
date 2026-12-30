import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import { encodeTerminalOutput, TerminalEmulatorRuntime } from "./terminal-emulator-runtime";

interface MockWrite {
  data: string | Uint8Array;
  callback?: () => void;
}

interface MockTerminalInstance {
  rows: number;
  cols: number;
  options: {
    theme?: unknown;
    scrollback?: number;
    fontFamily?: string;
    fontSize?: number;
  };
  writeCalls: MockWrite[];
  resetCalls: number;
  disposeCalls: number;
}

const terminalInstances = vi.hoisted(() => ({ values: [] as MockTerminalInstance[] }));

vi.mock("@xterm/addon-clipboard", () => ({
  ClipboardAddon: class {
    dispose(): void {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit(): void {}
    dispose(): void {}
  },
}));
vi.mock("@xterm/addon-image", () => ({
  ImageAddon: class {
    dispose(): void {}
  },
}));
vi.mock("@xterm/addon-ligatures/lib/addon-ligatures.mjs", () => ({
  LigaturesAddon: class {
    dispose(): void {}
  },
}));
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    onDidChangeResults(): { dispose(): void } {
      return { dispose: () => undefined };
    }
    findNext(): boolean {
      return false;
    }
    findPrevious(): boolean {
      return false;
    }
    clearDecorations(): void {}
    dispose(): void {}
  },
}));
vi.mock("@xterm/addon-unicode11", () => ({
  Unicode11Addon: class {
    dispose(): void {}
  },
}));
vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class {
    dispose(): void {}
  },
}));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    onContextLoss(): void {}
    dispose(): void {}
  },
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class MockTerminal implements MockTerminalInstance {
    rows = 24;
    cols = 80;
    unicode = { activeVersion: "" };
    parser = {
      registerCsiHandler: (_input: unknown, _handler: () => boolean) => ({
        dispose: () => undefined,
      }),
      registerDcsHandler: (_input: unknown, _handler: () => boolean) => ({
        dispose: () => undefined,
      }),
      registerOscHandler: (_code: number, _handler: (data: string) => boolean) => ({
        dispose: () => undefined,
      }),
    };
    options: MockTerminalInstance["options"] = {};
    writeCalls: MockWrite[] = [];
    resetCalls = 0;
    disposeCalls = 0;

    constructor(options: MockTerminalInstance["options"]) {
      this.options = { ...options };
      terminalInstances.values.push(this);
    }

    loadAddon(_addon: unknown): void {}
    registerLinkProvider(_provider: unknown): { dispose(): void } {
      return { dispose: () => undefined };
    }
    onWriteParsed(_listener: () => void): { dispose(): void } {
      return { dispose: () => undefined };
    }
    onScroll(_listener: () => void): { dispose(): void } {
      return { dispose: () => undefined };
    }
    open(_host: HTMLDivElement): void {}
    onData(_listener: (data: string) => void): { dispose(): void } {
      return { dispose: () => undefined };
    }
    attachCustomKeyEventHandler(_handler: (event: KeyboardEvent) => boolean): void {}
    write(data: string | Uint8Array, callback?: () => void): void {
      this.writeCalls.push({ data, ...(callback ? { callback } : {}) });
    }
    reset(): void {
      this.resetCalls += 1;
    }
    refresh(_start: number, _end: number): void {}
    resize(cols: number, rows: number): void {
      this.cols = cols;
      this.rows = rows;
    }
    scrollToLine(_line: number): void {}
    registerMarker(_cursorYOffset: number): { line: number; isDisposed: boolean; dispose(): void } {
      return { line: 0, isDisposed: false, dispose: () => undefined };
    }
    hasSelection(): boolean {
      return false;
    }
    getSelection(): string {
      return "";
    }
    paste(_text: string): void {}
    focus(): void {}
    blur(): void {}
    dispose(): void {
      this.disposeCalls += 1;
    }
  },
}));

function decode(data: string | Uint8Array): string {
  return typeof data === "string" ? data : new TextDecoder().decode(data);
}

describe("terminal emulator runtime output lifecycle", () => {
  let dom: JSDOM;

  beforeEach(() => {
    vi.useFakeTimers();
    dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
      pretendToBeVisual: true,
    });
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.window.document);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
    terminalInstances.values.length = 0;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("preserves write ordering, gates snapshots behind prior output, and flushes callbacks on unmount", () => {
    const root = dom.window.document.createElement("div");
    const host = dom.window.document.createElement("div");
    root.append(host);
    dom.window.document.body.append(root);
    const runtime = new TerminalEmulatorRuntime({ isMac: false });
    const committed: string[] = [];

    runtime.mount({
      root,
      host,
      scrollback: 200,
      theme: { background: "#101010" },
    });
    const terminal = terminalInstances.values[0];
    if (!terminal) {
      throw new Error("terminal was not created");
    }

    runtime.write({
      data: encodeTerminalOutput("first"),
      onCommitted: () => committed.push("first"),
    });
    runtime.write({
      data: encodeTerminalOutput("second"),
      onCommitted: () => committed.push("second"),
    });
    runtime.replay({ type: "data", data: encodeTerminalOutput("snapshot") });

    expect(terminal.writeCalls.map((call) => decode(call.data))).toEqual(["first", "second", ""]);
    expect(committed).toEqual([]);

    terminal.writeCalls[0]?.callback?.();
    terminal.writeCalls[1]?.callback?.();
    expect(committed).toEqual(["first", "second"]);
    terminal.writeCalls[2]?.callback?.();
    expect(terminal.writeCalls.map((call) => decode(call.data))).toEqual([
      "first",
      "second",
      "",
      "snapshot",
    ]);
    terminal.writeCalls[3]?.callback?.();
    expect(committed).toEqual(["first", "second"]);

    runtime.write({
      data: encodeTerminalOutput("pending"),
      onCommitted: () => committed.push("pending"),
    });
    runtime.unmount();
    expect(committed).toEqual(["first", "second", "pending"]);
    expect(terminal.disposeCalls).toBe(1);
  });

  it("resets input modes at the replay barrier and applies the replayed modes", async () => {
    const root = dom.window.document.createElement("div");
    const host = dom.window.document.createElement("div");
    dom.window.document.body.append(root);
    const runtime = new TerminalEmulatorRuntime({ isMac: false });
    const modeChanges: Array<{ kittyKeyboardFlags: number; bracketedPaste: boolean }> = [];
    runtime.setCallbacks({
      callbacks: {
        onInputModeChange: (state) => {
          modeChanges.push({
            kittyKeyboardFlags: state.kittyKeyboardFlags,
            bracketedPaste: Boolean(state.bracketedPaste),
          });
        },
      },
    });
    runtime.mount({
      root,
      host,
      scrollback: 50,
      theme: { background: "#202020" },
    });
    const terminal = terminalInstances.values[0];
    if (!terminal) {
      throw new Error("terminal was not created");
    }

    runtime.write({ data: encodeTerminalOutput("\x1b[>7u\x1b[?2004h") });
    expect(runtime.getInputModeState()).toMatchObject({
      kittyKeyboardFlags: 7,
      bracketedPaste: true,
    });
    const replay = "A\x1b[?2004h";
    runtime.replay({ type: "begin", rows: 1, cols: 4, retainedHistoryLines: 0 });
    runtime.replay({ type: "data", data: encodeTerminalOutput(replay) });
    runtime.replay({ type: "end" });
    expect(terminal.writeCalls.map((call) => decode(call.data))).toEqual([
      "\x1b[>7u\x1b[?2004h",
      "",
    ]);
    terminal.writeCalls[0].callback?.();
    terminal.writeCalls[1].callback?.();
    expect(terminal).toMatchObject({ rows: 1, cols: 4 });
    expect(modeChanges.at(-1)).toEqual({ kittyKeyboardFlags: 0, bracketedPaste: false });
    terminal.writeCalls[2].callback?.();
    expect(decode(terminal.writeCalls[3].data)).toBe(replay);
    expect(modeChanges.at(-1)).toEqual({ kittyKeyboardFlags: 0, bracketedPaste: true });
    terminal.writeCalls[3].callback?.();
    await Promise.resolve();
    runtime.unmount();
  });
});
