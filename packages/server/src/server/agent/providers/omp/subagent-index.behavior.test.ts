import { describe, expect, test } from "vitest";

import { OmpSubagentIndex } from "./subagent-index.js";
import type {
  OmpSubagentEventPayload,
  OmpSubagentLifecyclePayload,
  OmpSubagentProgressPayload,
} from "./rpc-types.js";

describe("OMP subagent transcript state", () => {
  test("updates one subagent card across lifecycle and progress events", () => {
    const index = new OmpSubagentIndex();
    const parent = {};
    const lifecycle: OmpSubagentLifecyclePayload = {
      id: "worker-1",
      agent: "explore",
      description: "Find the relevant files",
      status: "started",
      parentToolCallId: "task-1",
      index: 0,
    };
    const progress: OmpSubagentProgressPayload = {
      id: "worker-1",
      agent: "explore",
      task: "Inspect source",
      assignment: "Inspect source",
      parentToolCallId: "task-1",
      index: 0,
      progress: { id: "worker-1", status: "completed", resolvedModel: "openai/gpt-5" },
    };

    expect(index.handleLifecycle(parent, lifecycle)).toEqual([
      {
        type: "provider_subagent",
        provider: "omp",
        event: {
          type: "upsert",
          id: "worker-1",
          title: "explore",
          description: "Find the relevant files",
          status: "running",
          toolCallId: "task-1",
        },
      },
    ]);
    expect(index.handleProgress(parent, progress)).toEqual([
      {
        type: "provider_subagent",
        provider: "omp",
        event: {
          type: "upsert",
          id: "worker-1",
          title: "explore · gpt-5 (openai)",
          description: "Inspect source",
          status: "completed",
          toolCallId: "task-1",
        },
      },
    ]);
  });

  test("terminalizes only running children and keeps parent state isolated", () => {
    const index = new OmpSubagentIndex();
    const firstParent = {};
    const secondParent = {};
    const start = (id: string, parentToolCallId: string): OmpSubagentLifecyclePayload => ({
      id,
      agent: "task",
      status: "started",
      parentToolCallId,
      index: 0,
    });

    index.handleLifecycle(firstParent, start("running", "call-1"));
    index.handleLifecycle(firstParent, { ...start("done", "call-2"), status: "completed" });
    index.handleLifecycle(secondParent, start("other", "call-3"));

    expect(index.terminalizeRunning(firstParent)).toEqual([
      {
        type: "provider_subagent",
        provider: "omp",
        event: {
          type: "upsert",
          id: "running",
          title: "task",
          description: null,
          status: "canceled",
          toolCallId: "call-1",
        },
      },
    ]);
    expect(index.terminalizeRunning(firstParent)).toEqual([]);
    expect(index.terminalizeRunning(secondParent)).toHaveLength(1);
  });

  test("maps completed session messages into provider subagent timeline events", async () => {
    const index = new OmpSubagentIndex();
    const parent = {};
    const payload: OmpSubagentEventPayload = {
      id: "worker-1",
      event: {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "done" }] },
      },
    };

    expect(await index.handleEvent(parent, payload)).toEqual([
      {
        type: "provider_subagent",
        provider: "omp",
        event: {
          type: "timeline",
          id: "worker-1",
          item: { type: "assistant_message", text: "done", messageId: "omp-history-assistant-1" },
        },
      },
    ]);
  });
});
