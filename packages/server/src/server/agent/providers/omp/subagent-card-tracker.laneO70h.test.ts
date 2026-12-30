import { describe, expect, test } from "vitest";

import type { OmpSubagentLifecyclePayload, OmpSubagentProgressPayload } from "./rpc-types.js";
import { OmpSubagentCardTracker } from "./subagent-card-tracker.js";

const lifecycle: OmpSubagentLifecyclePayload = {
  id: "Worker",
  agent: "task",
  description: "Inspect repository",
  status: "started",
  sessionFile: "/offline/worker.jsonl",
  parentToolCallId: "task-1",
  index: 0,
};

function progress(
  status: "running" | "completed",
  recentTools: Array<{ tool: string; args: string; endMs: number }>,
): OmpSubagentProgressPayload {
  return {
    index: 0,
    agent: "task",
    task: "Inspect repository",
    parentToolCallId: "task-1",
    sessionFile: "/offline/worker.jsonl",
    progress: { id: "Worker", status, recentTools },
  };
}

describe("OMP subagent card recovery lane O70h", () => {
  test("folds lifecycle, repeated progress, and completion into one stable detail", () => {
    const emissions: string[] = [];
    const tracker = new OmpSubagentCardTracker();

    tracker.handleLifecycle(lifecycle, (id) => {
      emissions.push(id);
      return true;
    });
    tracker.handleProgress(
      progress("running", [{ tool: "bash", args: "echo one", endMs: 1 }]),
      (id) => {
        emissions.push(id);
        return true;
      },
    );
    tracker.handleProgress(
      progress("running", [
        { tool: "bash", args: "echo one", endMs: 1 },
        { tool: "yield", args: "", endMs: 2 },
      ]),
      (id) => {
        emissions.push(id);
        return true;
      },
    );
    tracker.handleProgress(progress("completed", [{ tool: "yield", args: "", endMs: 2 }]), (id) => {
      emissions.push(id);
      return true;
    });

    expect(emissions).toEqual(["task-1"]);
    expect(
      tracker.detailFor("task-1", {
        type: "sub_agent",
        subAgentType: "task",
        description: "fallback",
        log: "",
      }),
    ).toEqual({
      type: "sub_agent",
      subAgentType: "task",
      description: "fallback",
      childSessionId: "/offline/worker.jsonl",
      log: "",
    });

    expect(emissions).toEqual(["task-1"]);
  });

  test("ignores malformed lifecycle and progress payloads without corrupting a valid card", () => {
    const emissions: string[] = [];
    const tracker = new OmpSubagentCardTracker();
    tracker.handleLifecycle({ ...lifecycle, parentToolCallId: "  " }, () => false);
    tracker.handleProgress({ ...progress("running", []), parentToolCallId: "  " }, () => false);
    expect(emissions).toEqual([]);
    expect(tracker.detailFor("missing", { type: "sub_agent", log: "fallback" })).toEqual({
      type: "sub_agent",
      log: "fallback",
    });
  });
});
