/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { DictationControls, DictationOverlay } from "./dictation-controls";

void testI18n;

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function baseProps() {
  return {
    volume: 0.4,
    duration: 65,
    isRecording: false,
    isProcessing: false,
    status: { kind: "idle" } as const,
    onStart: vi.fn(),
    onCancel: vi.fn(),
    onAccept: vi.fn(),
    onAcceptAndSend: vi.fn(),
  };
}

describe("dictation controls", () => {
  it("exposes an idle start action and respects the disabled state", () => {
    const props = baseProps();
    const { rerender } = render(<DictationControls {...props} disabled />);

    const start = screen.getByRole("button", { name: "Start voice dictation" });
    expect(start.hasAttribute("disabled")).toBe(true);
    fireEvent.click(start);
    expect(props.onStart).not.toHaveBeenCalled();

    rerender(<DictationControls {...props} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Start voice dictation" }));
    expect(props.onStart).toHaveBeenCalledTimes(1);
  });

  it("shows the recording timer and sends each active action to its handler", () => {
    const props = {
      ...baseProps(),
      isRecording: true,
      status: { kind: "recording" } as const,
    };
    render(<DictationControls {...props} />);

    expect(screen.getByText("01:05")).not.toBeNull();
    fireEvent.click(screen.getByLabelText("Cancel dictation"));
    fireEvent.click(screen.getByLabelText("Insert transcription"));
    fireEvent.click(screen.getByLabelText("Insert transcription and send"));

    expect(props.onCancel).toHaveBeenCalledTimes(1);
    expect(props.onAccept).toHaveBeenCalledTimes(1);
    expect(props.onAcceptAndSend).toHaveBeenCalledTimes(1);
  });

  it("blocks cancellation while processing and exposes retry plus discard after failure", () => {
    const processing = {
      ...baseProps(),
      isRecording: true,
      isProcessing: true,
      status: { kind: "uploading" } as const,
    };
    const { rerender } = render(<DictationControls {...processing} />);

    const cancel = screen.getByLabelText("Cancel dictation");
    expect(cancel.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByLabelText("Insert transcription")).toBeNull();

    const failed = {
      ...baseProps(),
      status: { kind: "failed" } as const,
      onDiscard: vi.fn(),
      onRetry: vi.fn(),
    };
    rerender(<DictationControls {...failed} />);

    fireEvent.click(screen.getByLabelText("Cancel dictation"));
    fireEvent.click(screen.getByLabelText("Retry dictation"));
    expect(failed.onDiscard).toHaveBeenCalledTimes(1);
    expect(failed.onRetry).toHaveBeenCalledTimes(1);
  });

  it("keeps the overlay failure visible and offers retry instead of insertion", () => {
    const props = {
      ...baseProps(),
      status: { kind: "failed" } as const,
      errorText: "Transcription service unavailable",
      onRetry: vi.fn(),
      onDiscard: vi.fn(),
    };
    render(<DictationOverlay {...props} />);

    expect(screen.getByText("Dictation failed: Transcription service unavailable")).not.toBeNull();
    expect(screen.getByLabelText("Retry dictation")).not.toBeNull();
    expect(screen.queryByLabelText("Insert transcription")).toBeNull();
    fireEvent.click(screen.getByLabelText("Retry dictation"));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });
});
