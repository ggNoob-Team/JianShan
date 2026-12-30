/** @vitest-environment jsdom */
import React, { forwardRef, useCallback, useImperativeHandle, useRef } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import type { TerminalInputHandle } from "./terminal-input.types";
import { createNativeTerminalKeyEvent, type NativeTerminalKeyEvent } from "./terminal-key-events";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  value: true,
  writable: true,
  configurable: true,
});

vi.mock("react-native", () => ({
  StyleSheet: { create: () => ({ input: {} }) },
}));

interface MockTextInputProps {
  accessibilityLabel?: string;
  testID?: string;
  onBlur?: () => void;
  onChangeText?: (text: string) => void;
  onFocus?: () => void;
  onKeyPress?: (event: { nativeEvent: { key: string } }) => void;
}

vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: forwardRef<EditingTextInputHandle, MockTextInputProps>(
    function MockInput(props, ref) {
      const inputRef = useRef<HTMLInputElement>(null);
      const { onChangeText, onKeyPress } = props;
      const handleChange = useCallback(
        (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.currentTarget.value),
        [onChangeText],
      );
      const handleKeyDown = useCallback(
        (event: React.KeyboardEvent<HTMLInputElement>) =>
          onKeyPress?.({ nativeEvent: { key: event.key } }),
        [onKeyPress],
      );
      useImperativeHandle(ref, () => ({
        focus: () => inputRef.current?.focus(),
        blur: () => inputRef.current?.blur(),
        isFocused: () => document.activeElement === inputRef.current,
        getText: () => inputRef.current?.value ?? "",
        setSelection: (selection: { start: number; end: number }) =>
          inputRef.current?.setSelectionRange(selection.start, selection.end),
        reset: () => {
          if (inputRef.current) inputRef.current.value = "";
        },
        getNativeRef: () => inputRef.current,
        replaceText: (value: string) => {
          if (inputRef.current) inputRef.current.value = value;
        },
      }));
      return (
        <input
          aria-label={props.accessibilityLabel}
          data-testid={props.testID}
          onBlur={props.onBlur}
          onChange={handleChange}
          onFocus={props.onFocus}
          onKeyDown={handleKeyDown}
          ref={inputRef}
        />
      );
    },
  ),
}));

const { TerminalInput, createTerminalTextInputState } = await import("./terminal-input.native");

type NativeInputProps = React.ComponentProps<typeof TerminalInput>;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  vi.unstubAllGlobals();
});

function renderInput(props: Partial<NativeInputProps> = {}) {
  const input: NativeInputProps = {
    isKeyboardVisible: true,
    ...props,
  };
  act(() => {
    root?.render(<TerminalInput {...input} />);
  });
  const element = container?.querySelector<HTMLInputElement>(
    '[data-testid="terminal-native-input"]',
  );
  if (!element) throw new Error("Missing terminal input");
  return element;
}

function TerminalCallbackProbe({
  inputData,
  keyEvents,
  focusEvents,
  inputRef,
}: {
  inputData: string[];
  keyEvents: NativeTerminalKeyEvent[];
  focusEvents: string[];
  inputRef: React.RefObject<TerminalInputHandle | null>;
}) {
  const callbacks = React.useMemo(
    () => ({
      onFocus: () => focusEvents.push("focus"),
      onInput: (data: string) => inputData.push(data),
      onTerminalKey: (event: NativeTerminalKeyEvent) => keyEvents.push(event),
    }),
    [focusEvents, inputData, keyEvents],
  );
  return (
    <TerminalInput
      isKeyboardVisible={false}
      onFocus={callbacks.onFocus}
      onInput={callbacks.onInput}
      onTerminalKey={callbacks.onTerminalKey}
      ref={inputRef}
    />
  );
}

describe("native terminal input upstream AI70 Wave219", () => {
  it("translates printable keys, arrows, backspace, enter, and late submit text", () => {
    const state = createTerminalTextInputState();
    expect(state.receiveKeyPress("a")).toEqual({ data: "a", shouldClear: false });
    expect(state.receiveKeyPress("b")).toEqual({ data: "b", shouldClear: false });
    expect(state.receiveKeyPress("Backspace")).toEqual({ data: "\x7f", shouldClear: false });
    expect(state.receiveKeyPress("ArrowUp")).toEqual({
      data: "",
      key: "ArrowUp",
      shouldClear: false,
    });
    expect(state.receiveKeyPress("Enter")).toEqual({ data: "\r", shouldClear: true });
    expect(state.receiveTextChange("ab\n")).toEqual({ data: "", shouldClear: true });
    expect(state.receiveKeyPress("return")).toEqual({ data: "\r", shouldClear: true });
    expect(state.receiveTextChange("ab\n")).toEqual({ data: "", shouldClear: true });
    expect(state.receiveKeyPress("Escape")).toEqual({ data: "", shouldClear: false });
  });

  it("rewrites CJK composition, swallows ordinary replacements, and re-syncs after reset", () => {
    const state = createTerminalTextInputState();
    expect(state.receiveTextChange("nihao")).toEqual({ data: "nihao", shouldClear: false });
    expect(state.receiveTextChange("你好")).toEqual({
      data: "\x7f\x7f\x7f\x7f\x7f你好",
      shouldClear: false,
    });
    expect(state.receiveTextChange("世界")).toEqual({
      data: "\x7f\x7f世界",
      shouldClear: false,
    });
    expect(state.receiveKeyPress("Backspace")).toEqual({ data: "\x7f", shouldClear: false });

    state.reset();
    expect(state.receiveTextChange("abc")).toEqual({ data: "abc", shouldClear: false });
    expect(state.receiveTextChange("abd")).toEqual({ data: "", shouldClear: false });
    expect(state.receiveKeyPress("Backspace")).toEqual({ data: "", shouldClear: false });
    state.reset();
    expect(state.receiveTextChange("한")).toEqual({ data: "한", shouldClear: false });
    expect(state.receiveTextChange("한국")).toEqual({ data: "국", shouldClear: false });
  });

  it("mounts the native input and forwards text, terminal keys, and reset behavior", () => {
    const inputData: string[] = [];
    const keyEvents: NativeTerminalKeyEvent[] = [];
    const focusEvents: string[] = [];
    const input = renderInput({
      onFocus: () => focusEvents.push("focus"),
      onInput: (data) => inputData.push(data),
      onTerminalKey: (event) => keyEvents.push(event),
    });

    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "h", bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "i", bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(inputData).toEqual(["h", "i", "\r"]);
    expect(keyEvents).toEqual([createNativeTerminalKeyEvent("ArrowUp")]);
    expect(focusEvents).toEqual([]);
    expect(input.value).toBe("");
  });

  it("exposes imperative focus, keyboard, and blur operations with a memory terminal callback", () => {
    const inputData: string[] = [];
    const keyEvents: NativeTerminalKeyEvent[] = [];
    const focusEvents: string[] = [];
    const ref = React.createRef<TerminalInputHandle>();
    act(() => {
      root?.render(
        <TerminalCallbackProbe
          focusEvents={focusEvents}
          inputData={inputData}
          inputRef={ref}
          keyEvents={keyEvents}
        />,
      );
    });
    const input = container?.querySelector<HTMLInputElement>(
      '[data-testid="terminal-native-input"]',
    );
    if (!input || !ref.current) throw new Error("Missing terminal input handle");

    act(() => {
      ref.current?.focus();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      ref.current?.showKeyboard();
      ref.current?.blur();
    });

    expect(focusEvents).toEqual(["focus", "focus"]);
    expect(inputData).toEqual([]);
    expect(keyEvents).toEqual([createNativeTerminalKeyEvent("ArrowLeft")]);
    expect(document.activeElement).not.toBe(input);
  });
});
