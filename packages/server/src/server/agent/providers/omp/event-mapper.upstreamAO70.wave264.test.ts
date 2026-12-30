import { describe, expect, it } from "vitest";
import { mapOmpRuntimeEventToTimelineItem } from "./event-mapper.js";

describe("OMP event mapper upstream AO70 Wave264", () => {
  it("maps supported notice, retry, fallback, goal, and compaction events to public timeline items", () => {
    expect(
      mapOmpRuntimeEventToTimelineItem({
        type: "notice",
        level: "warning",
        message: "Synthetic notice",
      }),
    ).toEqual({
      handled: true,
      item: { type: "notification", level: "warning", message: "Synthetic notice" },
    });
    expect(
      mapOmpRuntimeEventToTimelineItem({
        type: "auto_retry_start",
        attempt: 2,
        maxAttempts: 3,
        delayMs: 1500,
        errorMessage: "Synthetic timeout",
      }),
    ).toMatchObject({
      handled: true,
      item: {
        type: "tool_call",
        name: "omp_auto_retry",
        status: "running",
        detail: { label: "OMP retry 2/3", text: "Retrying in 1.5s: Synthetic timeout" },
      },
    });
    expect(
      mapOmpRuntimeEventToTimelineItem({
        type: "retry_fallback_succeeded",
        role: "planner",
        model: "synthetic-model",
      }),
    ).toMatchObject({
      handled: true,
      item: {
        type: "tool_call",
        name: "omp_retry_fallback",
        detail: { label: "OMP fallback succeeded for planner", text: "Using synthetic-model" },
      },
    });
    expect(
      mapOmpRuntimeEventToTimelineItem({
        type: "auto_compaction_end",
        aborted: false,
        willRetry: false,
        result: { tokensBefore: 2048 },
      }),
    ).toEqual({
      handled: true,
      item: { type: "compaction", status: "completed", trigger: "auto", preTokens: 2048 },
    });
  });

  it("returns exact handled log mappings for malformed supported events and false for unknown events", () => {
    expect(
      mapOmpRuntimeEventToTimelineItem({ type: "notice", level: "verbose", message: "bad" }),
    ).toEqual({ handled: true, item: null, logReason: "malformed_omp_notice" });
    expect(
      mapOmpRuntimeEventToTimelineItem({ type: "auto_retry_end", success: "yes", attempt: 1 }),
    ).toEqual({ handled: true, item: null, logReason: "malformed_omp_auto_retry_end" });
    expect(
      mapOmpRuntimeEventToTimelineItem({ type: "auto_compaction_start", reason: "synthetic" }),
    ).toEqual({ handled: true, item: null, logReason: "malformed_omp_auto_compaction_start" });
    expect(
      mapOmpRuntimeEventToTimelineItem({ type: "future_omp_event", value: "synthetic" }),
    ).toEqual({ handled: false });
    expect(mapOmpRuntimeEventToTimelineItem(null)).toEqual({ handled: false });
  });

  it("maps retry error recovery from failed to completed with stable public fields", () => {
    const failed = mapOmpRuntimeEventToTimelineItem({
      type: "auto_retry_end",
      success: false,
      attempt: 1,
      finalError: "Synthetic failure",
    });
    const recovered = mapOmpRuntimeEventToTimelineItem({
      type: "auto_retry_end",
      success: true,
      attempt: 1,
    });
    expect(failed).toMatchObject({
      handled: true,
      item: {
        type: "tool_call",
        name: "omp_auto_retry",
        status: "failed",
        error: "Synthetic failure",
      },
    });
    expect(recovered).toMatchObject({
      handled: true,
      item: { type: "tool_call", name: "omp_auto_retry", status: "completed", error: null },
    });
  });
});
