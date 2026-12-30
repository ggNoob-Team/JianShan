import { describe, expect, it } from "vitest";
import { buildToolCallPresentation, type ToolCallPresentationIcon } from "./presentation";

const wrench: ToolCallPresentationIcon = () => null;
const eye: ToolCallPresentationIcon = () => null;
const brain: ToolCallPresentationIcon = () => null;
const icons = { wrench, eye, brain };

describe("tool call display media behavior", () => {
  it("maps file details to a readable summary and openable path", () => {
    const result = buildToolCallPresentation({
      toolName: "read_file",
      status: "completed",
      error: null,
      detail: { type: "read", filePath: "/repo/src/index.ts", content: "export {}" },
      resolveIcon: (name) => (name === "read_file" ? icons.eye : icons.wrench),
    });
    expect(result).toMatchObject({
      displayName: "Read",
      summary: "/repo/src/index.ts",
      icon: icons.eye,
      hasDetails: true,
      canOpenDetails: true,
      openFilePath: "/repo/src/index.ts",
      isPlan: false,
    });
  });

  it("shows loading state for pending details and error text for failed calls", () => {
    const loading = buildToolCallPresentation({
      toolName: "exec_command",
      status: "running",
      error: null,
      detail: { type: "unknown", input: {}, output: null },
      resolveIcon: () => icons.wrench,
    });
    expect(loading).toMatchObject({
      isLoadingDetails: true,
      hasDetails: false,
      canOpenDetails: true,
    });

    const failed = buildToolCallPresentation({
      toolName: "exec_command",
      status: "failed",
      error: { content: "permission denied" },
      resolveIcon: () => icons.wrench,
    });
    expect(failed.errorText).toContain("permission denied");
    expect(failed.hasDetails).toBe(true);
  });

  it("resolves plan outcomes from approval metadata and cancellation status", () => {
    const approved = buildToolCallPresentation({
      toolName: "ExitPlanMode",
      status: "completed",
      error: null,
      detail: { type: "plan", text: "Do it" },
      metadata: { approved: true },
      resolveIcon: () => icons.brain,
    });
    expect(approved).toMatchObject({ isPlan: true, planOutcome: "approved", icon: icons.brain });
    const pending = buildToolCallPresentation({
      toolName: "ExitPlanMode",
      status: "executing",
      error: null,
      detail: { type: "plan", text: "Do it" },
      resolveIcon: () => icons.brain,
    });
    expect(pending.planOutcome).toBe("pending");
    const cancelled = buildToolCallPresentation({
      toolName: "ExitPlanMode",
      status: "canceled",
      error: null,
      detail: { type: "plan", text: "Do it" },
      resolveIcon: () => icons.brain,
    });
    expect(cancelled.planOutcome).toBe("canceled");
  });
});
