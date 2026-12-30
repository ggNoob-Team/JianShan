/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { TaskListRow } from "@/components/task-list-row";
import type { TodoEntry } from "@/types/stream";

vi.mock("lucide-react-native", () => {
  const StubIcon = () => null;
  return { Circle: StubIcon, CircleCheck: StubIcon, CircleDot: StubIcon };
});

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Choice = "chat" | "terminal" | "browser";

const choices = [
  { value: "chat" as const, label: "Chat" },
  { value: "terminal" as const, label: "Terminal" },
  { value: "browser" as const, label: "Browser", disabled: true, testID: "browser-choice" },
];

describe("visible controls", () => {
  it("marks the current segment and changes selection from a user press", () => {
    const onValueChange = vi.fn<(value: Choice) => void>();
    render(
      <SegmentedControl
        options={choices}
        value="chat"
        onValueChange={onValueChange}
        testID="launch-kind"
      />,
    );

    expect(screen.getByTestId("launch-kind")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Chat" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "Terminal" }).getAttribute("aria-selected")).toBe(
      "false",
    );

    fireEvent.click(screen.getByRole("button", { name: "Terminal" }));

    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith("terminal");
  });

  it("does not submit a disabled segment and hides labels when compact display is requested", () => {
    const onValueChange = vi.fn<(value: Choice) => void>();
    render(
      <SegmentedControl options={choices} value="chat" onValueChange={onValueChange} hideLabels />,
    );

    expect(screen.queryByText("Chat")).toBeNull();
    expect(screen.queryByText("Terminal")).toBeNull();
    const browserButton = screen.getByTestId("browser-choice");
    expect(browserButton).toBeInstanceOf(HTMLButtonElement);
    if (!(browserButton instanceof HTMLButtonElement)) throw new Error("Expected a button");
    expect(browserButton.disabled).toBe(true);
    fireEvent.click(browserButton);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("keeps a selected segment inert when it is pressed again", () => {
    const onValueChange = vi.fn<(value: Choice) => void>();
    render(<SegmentedControl options={choices} value="chat" onValueChange={onValueChange} />);

    fireEvent.click(screen.getByRole("button", { name: "Chat" }));

    expect(onValueChange).not.toHaveBeenCalled();
  });
});

describe("task status rows", () => {
  const renderTask = (task: TodoEntry) => render(<TaskListRow task={task} />);

  it("shows the active form while an in-progress task is running", () => {
    renderTask({
      text: "Run the test suite",
      completed: false,
      status: "in_progress",
      activeForm: "Running tests",
    });

    expect(screen.getByText("Running tests")).not.toBeNull();
    expect(screen.queryByText("Run the test suite")).toBeNull();
  });

  it("shows the task text for a pending task and exposes it as the row label", () => {
    renderTask({ text: "Review the diff", completed: false, status: "pending" });

    expect(screen.getByText("Review the diff")).not.toBeNull();
    expect(screen.getByLabelText("Review the diff")).not.toBeNull();
  });

  it("keeps completed task text visible even when the status field is completed", () => {
    renderTask({ text: "Ship the fix", completed: false, status: "completed" });

    expect(screen.getByText("Ship the fix")).not.toBeNull();
    expect(screen.getByLabelText("Ship the fix")).not.toBeNull();
  });
});
