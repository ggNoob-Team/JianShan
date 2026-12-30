/** @vitest-environment jsdom */
import React, { createRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalEmulatorHandle } from "./terminal-emulator";

interface MockRuntimeInstance {
  callbacks: Record<string, unknown>;
  mountCalls: unknown[];
  writes: Uint8Array[];
  replays: unknown[];
  resizes: unknown[];
  focuses: number;
  blurs: number;
  unmounts: number;
  themes: unknown[];
  scrollbacks: number[];
  fonts: unknown[];
  setCallbacks(input: { callbacks: Record<string, unknown> }): void;
  setPendingModifiers(input: unknown): void;
  mount(input: unknown): void;
  write(input: { data: Uint8Array }): void;
  replay(input: unknown): void;
  setCharacterWidths(input: unknown): void;
  getInputModeState(): { bracketedPaste: boolean };
  resize(input?: unknown): void;
  focus(): void;
  blur(): void;
  setTheme(input: unknown): void;
  setScrollback(input: { lines: number }): void;
  setFont(input: unknown): void;
  clear(): void;
  unmount(): void;
  paste(text: string): void;
}

const runtimeInstances = vi.hoisted(() => ({ values: [] as MockRuntimeInstance[] }));

vi.mock("@xterm/xterm/css/xterm.css", () => ({ default: "" }));
vi.mock("expo/dom", () => ({
  useDOMImperativeHandle: (): void => undefined,
}));
vi.mock("@/desktop/host", () => ({ getDesktopHost: () => null }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: () => undefined }));
vi.mock("@/utils/web-focus", () => ({
  focusWithRetries: (): (() => void) => () => undefined,
}));
vi.mock("../terminal/runtime/terminal-emulator-runtime", () => ({
  TerminalEmulatorRuntime: class MockRuntime implements MockRuntimeInstance {
    callbacks: Record<string, unknown> = {};
    mountCalls: unknown[] = [];
    writes: Uint8Array[] = [];
    replays: unknown[] = [];
    resizes: unknown[] = [];
    focuses = 0;
    blurs = 0;
    unmounts = 0;
    themes: unknown[] = [];
    scrollbacks: number[] = [];
    fonts: unknown[] = [];

    constructor() {
      runtimeInstances.values.push(this);
    }

    setCallbacks(input: { callbacks: Record<string, unknown> }): void {
      this.callbacks = input.callbacks;
    }
    setPendingModifiers(_input: unknown): void {}
    mount(input: unknown): void {
      this.mountCalls.push(input);
    }
    write(input: { data: Uint8Array }): void {
      this.writes.push(input.data);
    }
    replay(input: unknown): void {
      this.replays.push(input);
    }
    setCharacterWidths(_input: unknown): void {}
    getInputModeState(): { bracketedPaste: boolean } {
      return { bracketedPaste: false };
    }
    resize(input?: unknown): void {
      this.resizes.push(input);
    }
    focus(): void {
      this.focuses += 1;
    }
    blur(): void {
      this.blurs += 1;
    }
    setTheme(input: unknown): void {
      this.themes.push(input);
    }
    setScrollback(input: { lines: number }): void {
      this.scrollbacks.push(input.lines);
    }
    setFont(input: unknown): void {
      this.fonts.push(input);
    }
    clear(): void {}
    unmount(): void {
      this.unmounts += 1;
    }
    paste(_text: string): void {}
  },
}));

import TerminalEmulator from "./terminal-emulator";

function callCallback(runtime: MockRuntimeInstance, name: string, ...args: unknown[]): void {
  const callback = runtime.callbacks[name];
  if (typeof callback === "function") {
    callback(...args);
  }
}

const STABLE_PENDING_MODIFIERS = { ctrl: false, shift: false, alt: false };
let activeReadyChanges: Array<{ streamKey: string; isReady: boolean }> = [];
function handleRendererReadyChange(change: { streamKey: string; isReady: boolean }): void {
  activeReadyChanges.push(change);
}

describe("TerminalEmulator rendered lifecycle", () => {
  beforeEach(() => {
    runtimeInstances.values.length = 0;
    activeReadyChanges = [];
  });

  afterEach(() => {
    cleanup();
  });

  it("mounts the runtime, exposes imperative output controls, forwards callbacks, and cleans up on stream changes", () => {
    const ref = createRef<TerminalEmulatorHandle>();
    const onInput = vi.fn();
    const onFocus = vi.fn();
    const onResize = vi.fn();

    const { rerender, unmount } = render(
      <TerminalEmulator
        ref={ref}
        streamKey="stream-a"
        scrollbackLines={200}
        supportsTerminalInputModeReplay={true}
        characterWidths="graphemes"
        onInput={onInput}
        onFocus={onFocus}
        onResize={onResize}
        onRendererReadyChange={handleRendererReadyChange}
        pendingModifiers={STABLE_PENDING_MODIFIERS}
      />,
    );

    const first = runtimeInstances.values[0];
    if (!first) {
      throw new Error("first terminal runtime was not created");
    }
    expect(first.mountCalls).toHaveLength(1);
    expect(activeReadyChanges).toEqual([{ streamKey: "stream-a", isReady: true }]);
    expect(screen.getByTestId("terminal-surface")).not.toBeNull();

    const output = new Uint8Array([65, 66]);
    ref.current?.writeOutput(output);
    ref.current?.replay({ type: "begin", rows: 24, cols: 80 });
    ref.current?.replay({ type: "data", data: output });
    ref.current?.replay({ type: "end" });
    ref.current?.paste("typed");
    ref.current?.paste("");
    ref.current?.claimSize();
    ref.current?.showKeyboard();
    ref.current?.blur();

    expect(first.writes).toEqual([output]);
    expect(first.replays).toEqual([
      { type: "begin", rows: 24, cols: 80 },
      { type: "data", data: output },
      { type: "end" },
    ]);
    expect(onInput).toHaveBeenCalledWith({ data: "typed", source: "terminal" });
    expect(first.resizes).toEqual([
      { forceClaim: true, shouldClaim: true },
      { forceClaim: true, shouldClaim: true },
    ]);
    expect(first.focuses).toBe(1);
    expect(first.blurs).toBe(1);

    callCallback(first, "onInput", "from-terminal");
    callCallback(first, "onResize", { rows: 24, cols: 80, shouldClaim: true });
    expect(onInput).toHaveBeenCalledWith({ data: "from-terminal", source: "terminal" });
    expect(onResize).toHaveBeenCalledWith({ rows: 24, cols: 80, shouldClaim: true });

    fireEvent.pointerDown(screen.getByTestId("terminal-surface"));
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(first.focuses).toBe(2);

    rerender(
      <TerminalEmulator
        ref={ref}
        streamKey="stream-b"
        scrollbackLines={450}
        supportsTerminalInputModeReplay={true}
        characterWidths="graphemes"
        onInput={onInput}
        onRendererReadyChange={handleRendererReadyChange}
      />,
    );

    const second = runtimeInstances.values[1];
    if (!second) {
      throw new Error("second terminal runtime was not created");
    }
    expect(first.unmounts).toBe(1);
    expect(second.mountCalls).toHaveLength(1);
    rerender(
      <TerminalEmulator
        ref={ref}
        streamKey="stream-b"
        scrollbackLines={500}
        supportsTerminalInputModeReplay={true}
        characterWidths="graphemes"
        onInput={onInput}
        onRendererReadyChange={handleRendererReadyChange}
      />,
    );
    expect(second.scrollbacks).toEqual([500]);
    expect(activeReadyChanges).toEqual([
      { streamKey: "stream-a", isReady: true },
      { streamKey: "stream-a", isReady: false },
      { streamKey: "stream-b", isReady: true },
    ]);

    unmount();
    expect(second.unmounts).toBe(1);
    expect(activeReadyChanges.at(-1)).toEqual({ streamKey: "stream-b", isReady: false });
  });
});
