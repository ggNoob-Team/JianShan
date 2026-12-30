/** @vitest-environment jsdom */
import React, { useCallback, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";

type Choice = "chat" | "terminal" | "browser";

const options: SegmentedControlOption<Choice>[] = [
  { value: "chat", label: "Chat" },
  { value: "terminal", label: "Terminal" },
  { value: "browser", label: "Browser", disabled: true, testID: "browser-segment" },
];

function ControlledSegments({
  initialValue,
  onValueChange,
}: {
  initialValue: Choice;
  onValueChange?: (value: Choice) => void;
}) {
  const [value, setValue] = useState(initialValue);
  const handleValueChange = useCallback(
    (nextValue: Choice) => {
      onValueChange?.(nextValue);
      setValue(nextValue);
    },
    [onValueChange],
  );

  return (
    <SegmentedControl
      options={options}
      value={value}
      onValueChange={handleValueChange}
      testID="segmented-control"
    />
  );
}

function segment(label: string): HTMLElement {
  return screen.getByRole("button", { name: label });
}

function expectSelection(selectedLabel: string, unselectedLabels: string[]): void {
  expect(segment(selectedLabel).getAttribute("aria-selected")).toBe("true");
  for (const label of unselectedLabels) {
    expect(segment(label).getAttribute("aria-selected")).toBe("false");
  }
}

function activateWithKeyboard(element: HTMLElement, key: "Enter" | " "): void {
  element.focus();
  fireEvent.keyDown(element, { key });
  fireEvent.keyUp(element, { key });
}

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SegmentedControl", () => {
  it("switches the controlled selection from a user press and exposes the selected state", () => {
    const onValueChange = vi.fn<(value: Choice) => void>();
    render(<ControlledSegments initialValue="chat" onValueChange={onValueChange} />);

    expect(screen.getByTestId("segmented-control").getAttribute("data-testid")).toBe(
      "segmented-control",
    );
    expectSelection("Chat", ["Terminal", "Browser"]);

    fireEvent.click(segment("Terminal"));

    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith("terminal");
    expectSelection("Terminal", ["Chat", "Browser"]);

    fireEvent.click(segment("Terminal"));

    expect(onValueChange).toHaveBeenCalledTimes(1);
    expectSelection("Terminal", ["Chat", "Browser"]);
  });

  it("keeps disabled segments unavailable to pointer and keyboard activation", () => {
    const onValueChange = vi.fn<(value: Choice) => void>();
    render(<ControlledSegments initialValue="chat" onValueChange={onValueChange} />);

    const browserSegment = screen.getByTestId("browser-segment");
    expect(browserSegment.getAttribute("aria-disabled")).toBe("true");
    expect(browserSegment.getAttribute("tabindex")).toBe("-1");

    fireEvent.click(browserSegment);
    activateWithKeyboard(browserSegment, "Enter");
    activateWithKeyboard(browserSegment, " ");

    expect(onValueChange).not.toHaveBeenCalled();
    expectSelection("Chat", ["Terminal", "Browser"]);
  });

  it("supports focus and activation on a focusable segment without changing the disabled segment", () => {
    const onValueChange = vi.fn<(value: Choice) => void>();
    render(<ControlledSegments initialValue="chat" onValueChange={onValueChange} />);

    const terminalSegment = segment("Terminal");
    expect(terminalSegment.getAttribute("tabindex")).toBe("0");
    terminalSegment.focus();
    expect(document.activeElement).toBe(terminalSegment);

    fireEvent.click(terminalSegment);
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenLastCalledWith("terminal");
    expectSelection("Terminal", ["Chat", "Browser"]);

    const chatSegment = segment("Chat");
    chatSegment.focus();
    expect(document.activeElement).toBe(chatSegment);
    fireEvent.click(chatSegment);
    expect(onValueChange).toHaveBeenCalledTimes(2);
    expect(onValueChange).toHaveBeenLastCalledWith("chat");
    expectSelection("Chat", ["Terminal", "Browser"]);
  });

  it("restores the parent-provided selection after the control is unmounted and mounted again", () => {
    const onValueChange = vi.fn<(value: Choice) => void>();
    const { unmount } = render(
      <SegmentedControl
        options={options}
        value="terminal"
        onValueChange={onValueChange}
        testID="segmented-control"
      />,
    );

    expectSelection("Terminal", ["Chat", "Browser"]);
    unmount();

    render(
      <SegmentedControl
        options={options}
        value="chat"
        onValueChange={onValueChange}
        testID="segmented-control"
      />,
    );

    expectSelection("Chat", ["Terminal", "Browser"]);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("does not invent a new selection when the value-change callback fails", () => {
    const callbackError = new Error("selection callback failed");
    const failures: Error[] = [];
    const onValueChange = vi.fn<(value: Choice) => void>(() => {
      failures.push(callbackError);
    });
    render(
      <SegmentedControl
        options={options}
        value="chat"
        onValueChange={onValueChange}
        testID="segmented-control"
      />,
    );

    fireEvent.click(segment("Terminal"));

    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(failures).toEqual([callbackError]);
    expect(onValueChange).toHaveBeenCalledWith("terminal");
    expectSelection("Chat", ["Terminal", "Browser"]);
  });
});
