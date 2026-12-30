import { describe, expect, it } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { AgentSessionConfig } from "../agent-sdk-types.js";
import { OpenCodeAgentClient } from "./opencode-agent.js";
import {
  TestOpenCodeClient,
  TestOpenCodeHarness,
} from "./opencode/test-utils/test-opencode-harness.js";

function createClient(runtime: TestOpenCodeHarness): OpenCodeAgentClient {
  return new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: runtime,
    createClient: runtime.createClient,
  });
}

function config(cwd = "/workspace/project"): AgentSessionConfig {
  return { provider: "opencode", cwd, model: "test/target" };
}

describe("OpenCode offline session and persistence flows", () => {
  it("lists archived root sessions by workspace, recency, and limit", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.experimentalSessionListResponse = {
      data: [
        {
          id: "old",
          directory: "/workspace/project",
          title: " Old ",
          time: { created: 1, updated: 10 },
        },
        {
          id: "new",
          directory: "/workspace/project",
          title: " New ",
          time: { created: 2, updated: 20 },
        },
        {
          id: "outside",
          directory: "/workspace/other",
          title: "Outside",
          time: { created: 3, updated: 30 },
        },
      ],
    };
    runtime.enqueueClient(openCode);
    const client = createClient(runtime);

    await expect(
      client.listImportableSessions({ cwd: "/workspace/project", limit: 1, scanLimit: 10 }),
    ).resolves.toEqual([
      {
        providerHandleId: "new",
        cwd: "/workspace/project",
        title: "New",
        firstPromptPreview: null,
        lastPromptPreview: null,
        lastActivityAt: new Date(20),
      },
    ]);
    expect(openCode.calls.experimentalSessionList).toEqual([
      {
        archived: true,
        roots: true,
        limit: 200,
        directory: "/workspace/project",
      },
    ]);
    expect(runtime.acquisitions[0]?.releaseCount).toBe(1);
  });

  it("resumes a persisted session with model and mode overrides through the offline SDK", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.sessionGetResponse = {
      data: {
        id: "session-1",
        directory: "/workspace/project",
        title: "Persisted",
        agent: "build",
        model: { providerID: "test", id: "source" },
      },
    };
    openCode.providerListResponse = {
      data: {
        connected: ["test"],
        all: [
          {
            id: "test",
            name: "Test",
            source: "api",
            models: { source: { name: "Source" }, target: { name: "Target" } },
          },
        ],
      },
    };
    runtime.enqueueClient(openCode);
    const client = createClient(runtime);

    const session = await client.resumeSession(
      {
        provider: "opencode",
        sessionId: "session-1",
        nativeHandle: "session-1",
        metadata: { provider: "opencode", cwd: "/workspace/project" },
      },
      { modeId: "plan", model: "test/target", thinkingOptionId: "default" },
    );
    try {
      expect(openCode.calls.sessionGet).toEqual([]);
      expect(openCode.calls.sessionUpdate).toEqual([]);
      expect(openCode.calls.providerList).toEqual([{ directory: "/workspace/project" }]);
      expect(await session.getRuntimeInfo()).toMatchObject({
        provider: "opencode",
        sessionId: "session-1",
        model: "test/target",
        modeId: "plan",
      });
    } finally {
      await session.close();
    }
    expect(runtime.acquisitions[0]?.releaseCount).toBe(1);
  });

  it("streams a completed assistant turn and preserves a typed timeline result", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.sessionPromptAsyncEvents = [
      {
        type: "message.updated",
        properties: {
          info: { id: "assistant-1", sessionID: "session-1", role: "assistant" },
        },
      },
      {
        type: "message.part.delta",
        properties: {
          sessionID: "session-1",
          messageID: "assistant-1",
          partID: "text-1",
          field: "text",
          delta: "offline answer",
        },
      },
      { type: "session.idle", properties: { sessionID: "session-1" } },
    ];
    runtime.enqueueClient(openCode);
    const client = createClient(runtime);
    const session = await client.createSession(config());
    try {
      const result = await session.run("offline prompt");
      expect(result.sessionId).toBe("session-1");
      expect(result.finalText).toBe("offline answer");
      expect(result.timeline).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "assistant_message", text: "offline answer" }),
        ]),
      );
      expect(openCode.calls.sessionPromptAsync).toEqual([
        expect.objectContaining({
          sessionID: "session-1",
          parts: [{ type: "text", text: "offline prompt" }],
        }),
      ]);
    } finally {
      await session.close();
    }
  });
});
