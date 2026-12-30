import { describe, expect, test } from "vitest";

import { importSessionFromPersistence } from "./provider-session-import.js";
import type { AgentStreamEvent } from "./agent-sdk-types.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";

describe("provider session import orchestration", () => {
  test("merges request overrides, resumes once, and separates timeline from subagent history", async () => {
    const historyEvents: AgentStreamEvent[] = [
      {
        type: "timeline",
        provider: "codex",
        timestamp: "2026-12-28T01:02:03.000Z",
        item: { type: "user_message", text: "old prompt" },
      },
      {
        type: "provider_subagent",
        provider: "codex",
        event: { type: "upsert", id: "child-1", title: "Child", status: "completed" },
      },
      { type: "turn_completed", provider: "codex" },
    ];
    const client = createTestAgentClient("codex", { historyEvents });
    const calls: Array<{ sessionId: string; config: string; cwd: string }> = [];

    const imported = await importSessionFromPersistence({
      provider: "codex",
      request: { providerHandleId: "native-session-1", cwd: "/workspace/imported" },
      context: {
        config: { provider: "codex", cwd: "/workspace/original", model: "gpt-5.4" },
        storedConfig: { provider: "codex", cwd: "/workspace/original", title: "Imported" },
        launchContext: { agentId: "agent-1", env: { FIXTURE: "1" } },
      },
      config: { model: "gpt-5.4-mini" },
      resumeSession: async (handle, config) => {
        calls.push({
          sessionId: handle.sessionId,
          config: config?.model ?? "",
          cwd: config?.cwd ?? "",
        });
        return client.resumeSession(handle, config);
      },
    });

    expect(calls).toEqual([
      { sessionId: "native-session-1", config: "gpt-5.4-mini", cwd: "/workspace/imported" },
    ]);
    expect(imported.config).toEqual({
      provider: "codex",
      cwd: "/workspace/imported",
      title: "Imported",
      model: "gpt-5.4-mini",
    });
    expect(imported.persistence).toEqual({
      provider: "codex",
      sessionId: "native-session-1",
      nativeHandle: "native-session-1",
      metadata: {
        provider: "codex",
        cwd: "/workspace/imported",
        conversationId: "native-session-1",
        title: "Imported",
        model: "gpt-5.4-mini",
      },
    });
    expect(imported.timeline).toEqual([
      {
        item: { type: "user_message", text: "old prompt" },
        timestamp: "2026-12-28T01:02:03.000Z",
      },
    ]);
    expect(imported.providerSubagentEvents).toEqual([historyEvents[1]]);
  });
});
