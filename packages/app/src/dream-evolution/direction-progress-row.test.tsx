// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { DreamDirectionActivity } from "@getpaseo/protocol/dream-evolution";
import { DirectionProgressRow } from "./direction-progress-row";

const translations: Record<string, string> = {
  "dreamEvolution.round": "Round {{round}}",
  "dreamEvolution.expandDetail": "Expand details",
  "dreamEvolution.collapseDetail": "Collapse details",
  "dreamEvolution.summary": "Summary",
  "dreamEvolution.goalGap": "Goal gap",
  "dreamEvolution.nextAction": "Next action",
  "dreamEvolution.blockedReason": "Blocked reason",
  "dreamEvolution.occurredAt": "Occurred",
  "dreamEvolution.evidence": "Evidence",
  "dreamEvolution.noEvidence": "No evidence",
};

function t(key: string, options?: Record<string, unknown>): string {
  return (translations[key] ?? key).replace("{{round}}", String(options?.round ?? ""));
}

function activity(round: number, summary: string, evidence: string[]): DreamDirectionActivity {
  return {
    record_id: `record-${round}`,
    round_id: `round-${round}`,
    round,
    phase: "execution_result",
    source: "judge",
    summary,
    direction: "Direction",
    goal_gap: `Round ${round} goal gap`,
    progress: "stalled",
    decision: "continue",
    evidence,
    next_action: `Round ${round} next action`,
    blocked_reason: `Round ${round} blocked reason`,
    run_id: `run-${round}`,
    occurred_at: `2026-12-09T10:${String(round).padStart(2, "0")}:00Z`,
  };
}

describe("DirectionProgressRow", () => {
  it("shows the summary by default and expands only the selected round details", () => {
    render(
      <>
        <DirectionProgressRow
          event={activity(20, "Round 20 summary", ["Round 20 evidence A", "Round 20 evidence B"])}
          phaseLabel="execution_result"
          occurredAt="Round 20 occurred"
          t={t}
          testID="round-20"
        />
        <DirectionProgressRow
          event={activity(21, "Round 21 summary", ["Round 21 evidence"])}
          phaseLabel="execution_result"
          occurredAt="Round 21 occurred"
          t={t}
          testID="round-21"
        />
      </>,
    );

    expect(screen.getByTestId("round-20-toggle").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByText("Round 20 summary")).toBeTruthy();
    expect(screen.getByText("Round 21 summary")).toBeTruthy();
    expect(screen.queryByText("Round 20 goal gap")).toBeNull();
    expect(screen.queryByText("Round 20 next action")).toBeNull();
    expect(screen.queryByText("Round 20 blocked reason")).toBeNull();
    expect(screen.queryByText("Round 20 occurred")).toBeNull();
    expect(screen.queryByText("continue")).toBeNull();
    expect(screen.queryByText("judge")).toBeNull();
    expect(screen.queryByText("Round 20 evidence A")).toBeNull();
    expect(screen.queryByText("Round 21 evidence")).toBeNull();

    fireEvent.click(screen.getByTestId("round-20-toggle"));

    expect(screen.getByTestId("round-20-toggle").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Round 20 summary")).toBeTruthy();
    expect(screen.getByText("Round 20 goal gap")).toBeTruthy();
    expect(screen.getByText("Round 20 next action")).toBeTruthy();
    expect(screen.getByText("Round 20 blocked reason")).toBeTruthy();
    expect(screen.getByText("Round 20 occurred")).toBeTruthy();
    expect(screen.getByText("continue")).toBeTruthy();
    expect(screen.getByText("judge")).toBeTruthy();
    expect(screen.getByText("Round 20 evidence A")).toBeTruthy();
    expect(screen.getByText("Round 20 evidence B")).toBeTruthy();
    expect(screen.queryByText("Round 21 evidence")).toBeNull();

    fireEvent.click(screen.getByTestId("round-20-toggle"));

    expect(screen.getByTestId("round-20-toggle").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Round 20 evidence A")).toBeNull();
  });

  it("shows the empty evidence state only after expanding that round", () => {
    render(
      <DirectionProgressRow
        event={activity(22, "Round 22 summary", [])}
        phaseLabel="execution_result"
        occurredAt="Round 22 occurred"
        t={t}
        testID="round-22"
      />,
    );

    expect(screen.queryByText("No evidence")).toBeNull();

    fireEvent.click(screen.getByTestId("round-22-toggle"));

    expect(screen.getByText("No evidence")).toBeTruthy();
  });
});
