import { describe, expect, it } from "vitest";

import {
  DEFAULT_TERMINAL_INPUT_MODE_STATE,
  TerminalInputModeTracker,
  terminalInputModeStatesEqual,
  terminalInputModeSupportsModifiedEnter,
} from "./terminal-input-mode.js";
import { encodeTerminalKeyInput } from "./terminal-key-input.js";
import {
  FileTransferOpcode,
  decodeFileTransferFrame,
  encodeFileTransferFrame,
} from "./binary-frames/file-transfer.js";
import { decodeBinaryFrame } from "./binary-frames/demux.js";
import {
  HOST_ROUTE_OPCODE,
  decodeHostRouteFrame,
  encodeHostRouteFrame,
} from "./binary-frames/host-route.js";
import {
  TerminalStreamOpcode,
  asUint8Array,
  decodeTerminalResizePayload,
  decodeTerminalSnapshotPayload,
  decodeTerminalStreamFrame,
  encodeTerminalResizePayload,
  encodeTerminalSnapshotPayload,
  encodeTerminalStreamFrame,
} from "./binary-frames/terminal.js";

describe("terminal input modes and key protocol", () => {
  it("tracks kitty keyboard stacks, queries, private modes, and split CSI input", () => {
    const tracker = new TerminalInputModeTracker();
    expect(tracker.feed("")).toEqual({ changed: false, responses: [] });
    expect(tracker.getState()).toEqual(DEFAULT_TERMINAL_INPUT_MODE_STATE);
    expect(tracker.feed("plain")).toEqual({ changed: false, responses: [] });
    expect(tracker.feed("\x1b[>3u")).toEqual({ changed: true, responses: [] });
    expect(tracker.getKittyKeyboardFlags()).toBe(3);
    expect(tracker.getPreamble()).toBe("\x1b[=3;1u");
    expect(tracker.feed("\x1b[?u")).toEqual({ changed: false, responses: ["\x1b[?3u"] });
    expect(tracker.feed("\x1b[=0;0u").changed).toBe(true);
    expect(tracker.getKittyKeyboardFlags()).toBe(0);
    expect(tracker.feed("\x1b[>5u\x1b[<1u").changed).toBe(true);
    expect(tracker.getKittyKeyboardFlags()).toBe(0);
    expect(tracker.feed("\x1b[?9001h\x1b[?1h\x1b[?2004h").changed).toBe(true);
    expect(tracker.supportsModifiedEnter()).toBe(true);
    expect(tracker.getPreamble()).toBe("\x1b[?9001h\x1b[?1h\x1b[?2004h");
    expect(tracker.feed("\x1b[?1l\x1b[?2004l\x1b[?9001l").changed).toBe(true);
    expect(tracker.getPreamble()).toBe("");
    expect(tracker.feed("\x1b[>")).toEqual({ changed: false, responses: [] });
    expect(tracker.feed("3u").changed).toBe(true);
    tracker.reset();
    expect(tracker.getState()).toEqual(DEFAULT_TERMINAL_INPUT_MODE_STATE);
  });

  it("compares mode states by normalized optional flags", () => {
    expect(
      terminalInputModeStatesEqual(
        { kittyKeyboardFlags: 1, win32InputMode: false },
        {
          kittyKeyboardFlags: 1,
          win32InputMode: false,
          applicationCursorKeys: false,
          bracketedPaste: false,
        },
      ),
    ).toBe(true);
    expect(
      terminalInputModeStatesEqual(
        { kittyKeyboardFlags: 1, win32InputMode: false },
        { kittyKeyboardFlags: 2, win32InputMode: false },
      ),
    ).toBe(false);
    expect(terminalInputModeSupportsModifiedEnter(DEFAULT_TERMINAL_INPUT_MODE_STATE)).toBe(false);
    expect(
      terminalInputModeSupportsModifiedEnter({
        ...DEFAULT_TERMINAL_INPUT_MODE_STATE,
        kittyKeyboardFlags: 1,
      }),
    ).toBe(true);
  });

  it("encodes printable, control, navigation, function, and modified enter keys", () => {
    expect(encodeTerminalKeyInput({ key: "" })).toBe("");
    expect(encodeTerminalKeyInput({ key: "a" })).toBe("a");
    expect(encodeTerminalKeyInput({ key: "a", shift: true })).toBe("A");
    expect(encodeTerminalKeyInput({ key: "a", ctrl: true })).toBe("\x01");
    expect(encodeTerminalKeyInput({ key: "?", ctrl: true, alt: true })).toBe("\x1b\x7f");
    expect(encodeTerminalKeyInput({ key: " ", ctrl: true })).toBe("\x00");
    expect(encodeTerminalKeyInput({ key: "[", ctrl: true })).toBe("\x1b");
    expect(encodeTerminalKeyInput({ key: "x", ctrl: true, alt: true })).toBe("\x1b\x18");
    expect(encodeTerminalKeyInput({ key: "€", ctrl: true })).toBe("\x0c");
    expect(encodeTerminalKeyInput({ key: "x", alt: true })).toBe("\x1bx");
    expect(encodeTerminalKeyInput({ key: "Enter" })).toBe("\r");
    expect(
      encodeTerminalKeyInput(
        { key: "Enter", ctrl: true },
        { inputMode: { ...DEFAULT_TERMINAL_INPUT_MODE_STATE, kittyKeyboardFlags: 1 } },
      ),
    ).toBe("\x1b[13;5u");
    expect(
      encodeTerminalKeyInput(
        { key: "Enter", ctrl: true, shift: true },
        { inputMode: { ...DEFAULT_TERMINAL_INPUT_MODE_STATE, win32InputMode: true } },
      ),
    ).toBe("\x1b[13;28;13;1;24;1_");
    expect(encodeTerminalKeyInput({ key: "Tab", shift: true })).toBe("\x1b[Z");
    expect(encodeTerminalKeyInput({ key: "Tab", alt: true })).toBe("\x1b\t");
    expect(encodeTerminalKeyInput({ key: "Backspace", alt: true })).toBe("\x1b\x7f");
    expect(encodeTerminalKeyInput({ key: "Escape" })).toBe("\x1b");
    expect(encodeTerminalKeyInput({ key: "ArrowUp" })).toBe("\x1b[A");
    expect(
      encodeTerminalKeyInput(
        { key: "ArrowUp", shift: true },
        { inputMode: { ...DEFAULT_TERMINAL_INPUT_MODE_STATE, applicationCursorKeys: true } },
      ),
    ).toBe("\x1b[1;2A");
    expect(encodeTerminalKeyInput({ key: "Home", ctrl: true })).toBe("\x1b[1;5H");
    expect(encodeTerminalKeyInput({ key: "Delete", alt: true })).toBe("\x1b[3;3~");
    expect(encodeTerminalKeyInput({ key: "F1" })).toBe("\x1bOP");
    expect(encodeTerminalKeyInput({ key: "F12", ctrl: true })).toBe("\x1b[24;5~");
    expect(encodeTerminalKeyInput({ key: "Unknown" })).toBe("");
  });
});

describe("terminal snapshots and binary frames", () => {
  const state = {
    rows: 2,
    cols: 3,
    scrollback: [[{ char: "S", bold: true, fg: 1, fgMode: 1 }, { char: "" }]],
    grid: [[{ char: "A", bg: 4, bgMode: 2 }, { char: " ", italic: true }, { char: "B" }]],
    cursor: { row: 0, col: 1, hidden: true, style: "underline" as const, blink: false },
  };

  it("preserves optional replay layout metadata in the snapshot wire contract", () => {
    const replayable = { ...state, gridWrapped: [true], scrollbackWrapped: [false] };
    expect(decodeTerminalSnapshotPayload(encodeTerminalSnapshotPayload(replayable))).toEqual(
      replayable,
    );
    expect(
      decodeTerminalSnapshotPayload(
        new TextEncoder().encode(JSON.stringify({ ...state, rows: "bad" })),
      ),
    ).toBeNull();
  });

  it("round-trips terminal frames and validates JSON payloads", () => {
    expect(asUint8Array("hello")).toEqual(new TextEncoder().encode("hello"));
    const backing = new ArrayBuffer(4);
    const view = new DataView(backing, 1, 2);
    expect(asUint8Array(backing)).toEqual(new Uint8Array(backing));
    expect(asUint8Array(view)).toEqual(new Uint8Array(backing, 1, 2));
    expect(asUint8Array(42)).toBeNull();
    const output = encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Output,
      slot: 7,
      payload: "ok",
    });
    expect(output).toEqual(new Uint8Array([1, 7, 111, 107]));
    expect(decodeTerminalStreamFrame(output)).toEqual({
      opcode: 1,
      slot: 7,
      payload: new Uint8Array([111, 107]),
    });
    expect(decodeTerminalStreamFrame(new Uint8Array([1]))).toBeNull();
    expect(decodeTerminalStreamFrame(new Uint8Array([255, 1]))).toBeNull();
    const resize = encodeTerminalResizePayload({ rows: 24, cols: 80, intent: "claim" });
    expect(decodeTerminalResizePayload(resize)).toEqual({ rows: 24, cols: 80, intent: "claim" });
    expect(decodeTerminalResizePayload(new TextEncoder().encode("{"))).toBeNull();
    const snapshot = encodeTerminalSnapshotPayload(state);
    expect(decodeTerminalSnapshotPayload(snapshot)).toEqual(state);
    expect(decodeTerminalSnapshotPayload(new TextEncoder().encode("{}"))).toBeNull();
  });

  it("round-trips file transfer frames and rejects malformed headers", () => {
    const metadata = {
      mime: "text/plain",
      size: 3,
      encoding: "utf-8" as const,
      modifiedAt: "2026-12-28T00:00:00Z",
      revision: "abc",
      fileName: "a.txt",
    };
    const begin = encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileBegin,
      requestId: "r1",
      metadata,
    });
    expect(decodeFileTransferFrame(begin)).toEqual({
      opcode: FileTransferOpcode.FileBegin,
      requestId: "r1",
      metadata,
      payload: new Uint8Array(),
    });
    const chunk = encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileChunk,
      requestId: "r1",
      payload: "abc",
    });
    expect(decodeFileTransferFrame(chunk)).toEqual({
      opcode: FileTransferOpcode.FileChunk,
      requestId: "r1",
      payload: new TextEncoder().encode("abc"),
    });
    const end = encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "r1" });
    expect(decodeFileTransferFrame(end)).toEqual({
      opcode: FileTransferOpcode.FileEnd,
      requestId: "r1",
      payload: new Uint8Array(),
    });
    expect(() =>
      encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "" }),
    ).toThrow("requestId is required");
    expect(() =>
      encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "x".repeat(256) }),
    ).toThrow("too long");
    expect(decodeFileTransferFrame(new Uint8Array())).toBeNull();
    expect(decodeFileTransferFrame(new Uint8Array([255, 1]))).toBeNull();
    expect(decodeFileTransferFrame(new Uint8Array([FileTransferOpcode.FileChunk, 0]))).toBeNull();
    expect(
      decodeFileTransferFrame(new Uint8Array([FileTransferOpcode.FileEnd, 1, 120, 1])),
    ).toBeNull();
    const badBegin = begin.slice(0, -1);
    expect(decodeFileTransferFrame(badBegin)).toBeNull();
    const invalidJson = begin.slice();
    invalidJson[6] = 0xff;
    expect(decodeFileTransferFrame(invalidJson)).toBeNull();
  });

  it("routes host frames and demuxes each supported binary protocol", () => {
    const terminal = encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Input,
      slot: 2,
      payload: new Uint8Array([9]),
    });
    const routed = encodeHostRouteFrame("host-1", terminal);
    expect(routed[0]).toBe(HOST_ROUTE_OPCODE);
    expect(decodeHostRouteFrame(routed)).toEqual({ routeId: "host-1", payload: terminal });
    expect(decodeBinaryFrame(routed)).toEqual({
      kind: "host_route",
      frame: { routeId: "host-1", payload: terminal },
    });
    expect(decodeBinaryFrame(terminal)).toEqual({
      kind: "terminal",
      frame: { opcode: 2, slot: 2, payload: new Uint8Array([9]) },
    });
    const file = encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileChunk,
      requestId: "r",
      payload: "x",
    });
    expect(decodeBinaryFrame(file)).toEqual({
      kind: "file_transfer",
      frame: {
        opcode: FileTransferOpcode.FileChunk,
        requestId: "r",
        payload: new Uint8Array([120]),
      },
    });
    expect(decodeBinaryFrame(new Uint8Array([0]))).toBeNull();
    expect(decodeHostRouteFrame(new Uint8Array([HOST_ROUTE_OPCODE]))).toBeNull();
    expect(decodeHostRouteFrame(new Uint8Array([HOST_ROUTE_OPCODE, 0, 2, 1]))).toBeNull();
  });
});
