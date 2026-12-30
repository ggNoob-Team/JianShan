import { describe, expect, it, vi } from "vitest";

vi.mock("@xterm/addon-clipboard", () => ({
  ClipboardAddon: class {
    dispose(): void {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    dispose(): void {}
  },
}));
vi.mock("@xterm/addon-image", () => ({
  ImageAddon: class {
    dispose(): void {}
  },
}));
vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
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
vi.mock("@xterm/addon-ligatures/lib/addon-ligatures.mjs", () => ({
  LigaturesAddon: class {
    dispose(): void {}
  },
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 0;
  },
}));
import {
  createTerminalKeyInput,
  dispatchTerminalKeyInput,
  EMPTY_TERMINAL_KEY_MODIFIERS,
  TERMINAL_VIRTUAL_KEY_BUTTONS,
} from "./terminal-key-dispatch";
import { encodeTerminalPaste, pasteTerminalClipboard } from "./terminal-paste";
import { resolveTerminalRestoreOptions } from "./terminal-restore-options";
import {
  getTerminalVirtualKeyboardControlId,
  resolveTerminalVirtualKeyboardRows,
  shouldShowTerminalFloatingCopyAction,
  shouldShowTerminalPasteAction,
  shouldShowTerminalVirtualKeyBar,
  TERMINAL_VIRTUAL_KEYBOARD_ROWS,
  TERMINAL_VIRTUAL_KEYBOARD_THREE_COLUMN_ROWS,
  TERMINAL_VIRTUAL_KEYBOARD_WIDE_ROWS,
} from "./terminal-virtual-keyboard";
import {
  createTerminalResizeEvent,
  encodeTerminalOutput,
  TerminalEmulatorRuntime,
} from "./terminal-emulator-runtime";
import type { TerminalInputModeState } from "@getpaseo/protocol/terminal-input-mode";

const NORMAL_MODE: TerminalInputModeState = {
  kittyKeyboardFlags: 0,
  win32InputMode: false,
  applicationCursorKeys: false,
};

const APPLICATION_CURSOR_MODE: TerminalInputModeState = {
  ...NORMAL_MODE,
  applicationCursorKeys: true,
};

describe("terminal runtime input and restore boundaries", () => {
  it("normalizes key transport and emits mode-aware arrow sequences", () => {
    const keyInput = createTerminalKeyInput({
      key: "ArrowUp",
      modifiers: { ctrl: true, shift: false, alt: true },
      meta: true,
    });
    expect(keyInput).toEqual({
      key: "ArrowUp",
      ctrl: true,
      shift: false,
      alt: true,
      meta: true,
    });

    const sent: string[] = [];
    dispatchTerminalKeyInput({
      keyInput: createTerminalKeyInput({
        key: TERMINAL_VIRTUAL_KEY_BUTTONS.up.key,
        modifiers: EMPTY_TERMINAL_KEY_MODIFIERS,
      }),
      inputMode: NORMAL_MODE,
      sendData: (data) => sent.push(data),
    });
    dispatchTerminalKeyInput({
      keyInput: createTerminalKeyInput({
        key: TERMINAL_VIRTUAL_KEY_BUTTONS.up.key,
        modifiers: EMPTY_TERMINAL_KEY_MODIFIERS,
      }),
      inputMode: APPLICATION_CURSOR_MODE,
      sendData: (data) => sent.push(data),
    });
    expect(sent).toEqual(["\x1b[A", "\x1bOA"]);
  });

  it("does not paste empty clipboard content and safely wraps bracketed content", async () => {
    const pasted: string[] = [];
    await pasteTerminalClipboard({
      clipboard: { readText: async () => "" },
      terminal: { paste: (text) => pasted.push(text) },
    });
    expect(pasted).toEqual([]);
    expect(
      encodeTerminalPaste({
        text: "one\x1b[201~two",
        bracketedPaste: true,
      }),
    ).toBe("\x1b[200~one[201~two\x1b[201~");
  });

  it("keeps restore requests visible-only and gates PTY resize ownership", () => {
    expect(
      resolveTerminalRestoreOptions({
        supportsTerminalRestoreModes: true,
        scrollbackLines: 200,
        canClaimSize: true,
        size: { rows: 40, cols: 120 },
      }),
    ).toEqual({
      mode: "visible-snapshot",
      scrollbackLines: 200,
      size: { rows: 40, cols: 120 },
    });
    expect(
      resolveTerminalRestoreOptions({
        supportsTerminalRestoreModes: true,
        scrollbackLines: 200,
        canClaimSize: false,
        size: { rows: 40, cols: 120 },
      }),
    ).toEqual({ mode: "visible-snapshot", scrollbackLines: 200 });
  });

  it("selects keyboard layouts at the width boundaries and exposes stable control ids", () => {
    expect(resolveTerminalVirtualKeyboardRows({ isCompact: false, availableWidth: 299 })).toBe(
      TERMINAL_VIRTUAL_KEYBOARD_THREE_COLUMN_ROWS,
    );
    expect(resolveTerminalVirtualKeyboardRows({ isCompact: false, availableWidth: 300 })).toBe(
      TERMINAL_VIRTUAL_KEYBOARD_ROWS,
    );
    expect(resolveTerminalVirtualKeyboardRows({ isCompact: false, availableWidth: 660 })).toBe(
      TERMINAL_VIRTUAL_KEYBOARD_WIDE_ROWS,
    );
    expect(resolveTerminalVirtualKeyboardRows({ isCompact: true, availableWidth: 900 })).toBe(
      TERMINAL_VIRTUAL_KEYBOARD_ROWS,
    );
    expect(getTerminalVirtualKeyboardControlId({ type: "paste" })).toBe("terminal-paste");
    expect(getTerminalVirtualKeyboardControlId({ type: "modifier", modifier: "ctrl" })).toBe(
      "terminal-key-ctrl",
    );
    expect(shouldShowTerminalVirtualKeyBar({ hasSoftwareKeyboard: false, isCompact: false })).toBe(
      false,
    );
    expect(shouldShowTerminalVirtualKeyBar({ hasSoftwareKeyboard: true, isCompact: false })).toBe(
      true,
    );
    expect(shouldShowTerminalPasteAction({ hasSoftwareKeyboard: true })).toBe(true);
    expect(
      shouldShowTerminalFloatingCopyAction({ hasSoftwareKeyboard: true, hasSelection: true }),
    ).toBe(true);
  });
});

describe("terminal emulator pure runtime behavior", () => {
  it("replays begin/data/end through the public runtime boundary", () => {
    const runtime = new TerminalEmulatorRuntime({ isMac: false });
    runtime.replay({ type: "begin", rows: 24, cols: 80 });
    runtime.replay({ type: "data", data: encodeTerminalOutput("replayed") });
    runtime.replay({ type: "end" });
    expect(runtime.getInputModeState().bracketedPaste).toBe(false);
  });

  it("normalizes resize claims and encodes output without a mounted renderer", () => {
    expect(
      createTerminalResizeEvent({ rows: 24, cols: 80, shouldClaim: false, forceClaim: true }),
    ).toEqual({ rows: 24, cols: 80, shouldClaim: false, forceClaim: false });
    expect(
      createTerminalResizeEvent({ rows: 24, cols: 80, shouldClaim: true, forceClaim: true }),
    ).toEqual({ rows: 24, cols: 80, shouldClaim: true, forceClaim: true });
    expect(new TextDecoder().decode(encodeTerminalOutput("输出"))).toBe("输出");

    const runtime = new TerminalEmulatorRuntime({ isMac: false });
    let committed = 0;
    runtime.write({
      data: new Uint8Array(0),
      onCommitted: () => {
        committed += 1;
      },
    });
    expect(committed).toBe(1);
    expect(runtime.getInputModeState()).toEqual({
      kittyKeyboardFlags: 0,
      win32InputMode: false,
      applicationCursorKeys: false,
      bracketedPaste: false,
    });
  });
});
