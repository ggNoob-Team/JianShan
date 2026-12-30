import { describe, expect, it } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { OpenCodeAgentClient } from "./opencode-agent.js";
import {
  TestOpenCodeClient,
  TestOpenCodeHarness,
} from "./opencode/test-utils/test-opencode-harness.js";

function assistantStreamEvents(text = "normal answer") {
  return [
    {
      type: "message.updated",
      properties: { info: { id: "assistant-1", sessionID: "session-1", role: "assistant" } },
    },
    {
      type: "message.part.delta",
      properties: {
        sessionID: "session-1",
        messageID: "assistant-1",
        partID: "reasoning-1",
        field: "reasoning",
        delta: "checking",
      },
    },
    {
      type: "message.part.delta",
      properties: {
        sessionID: "session-1",
        messageID: "assistant-1",
        partID: "text-1",
        field: "text",
        delta: text,
      },
    },
    { type: "session.idle", properties: { sessionID: "session-1" } },
  ];
}

describe("OpenCode agent offline recovery and failure contract", () => {
  it("resumes a persisted session with the saved public configuration and releases it", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.providerListResponse = {
      data: {
        connected: ["test"],
        all: [{ id: "test", name: "Test", source: "api", models: { target: { name: "Target" } } }],
      },
    };
    runtime.enqueueClient(openCode);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });

    const session = await client.resumeSession(
      {
        provider: "opencode",
        sessionId: "session-resume",
        nativeHandle: "session-resume",
        metadata: { provider: "opencode", cwd: "/offline/project" },
      },
      { modeId: "plan", model: "test/target", thinkingOptionId: "default" },
    );
    try {
      await expect(session.getRuntimeInfo()).resolves.toEqual({
        provider: "opencode",
        sessionId: "session-resume",
        model: "test/target",
        modeId: "plan",
        thinkingOptionId: null,
      });
      expect(openCode.calls.providerList).toEqual([{ directory: "/offline/project" }]);
    } finally {
      await session.close();
    }
    expect(runtime.acquisitions.every((acquisition) => acquisition.releaseCount === 1)).toBe(true);
  });

  it("surfaces a prompt transport failure and still releases the session lease", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.sessionPromptAsyncImplementation = async () => {
      throw new Error("offline prompt failed");
    };
    runtime.enqueueClient(openCode);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({ provider: "opencode", cwd: "/offline/project" });
    try {
      await expect(session.run("trigger failure")).rejects.toThrow("offline prompt failed");
      expect(openCode.calls.sessionPromptAsync).toHaveLength(1);
    } finally {
      await session.close();
    }
    expect(runtime.acquisitions.every((acquisition) => acquisition.releaseCount === 1)).toBe(true);
  });

  it("streams reasoning and assistant deltas into one completed public turn", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.sessionPromptAsyncEvents = assistantStreamEvents();
    runtime.enqueueClient(openCode);
    const session = await new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    }).createSession({ provider: "opencode", cwd: "/offline/project" });
    try {
      const result = await session.run("answer normally");
      expect(result.finalText).toBe("normal answer");
      expect(result.timeline).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "assistant_message", text: "normal answer" }),
          expect.objectContaining({ type: "reasoning", text: "checking" }),
        ]),
      );
      expect(openCode.calls.sessionPromptAsync).toEqual([
        expect.objectContaining({
          sessionID: "session-1",
          parts: [{ type: "text", text: "answer normally" }],
        }),
      ]);
    } finally {
      await session.close();
    }
  });

  it("recovers the same session after an unavailable prompt transport", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    let attempts = 0;
    openCode.sessionPromptAsyncImplementation = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("temporary OpenCode unavailable");
      for (const event of assistantStreamEvents("recovered answer")) openCode.emitEvent(event);
      return {};
    };
    runtime.enqueueClient(openCode);
    const session = await new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    }).createSession({ provider: "opencode", cwd: "/offline/project" });
    try {
      await expect(session.run("first attempt")).rejects.toThrow("temporary OpenCode unavailable");
      await expect(session.run("retry attempt")).resolves.toMatchObject({
        finalText: "recovered answer",
        sessionId: "session-1",
      });
      expect(openCode.calls.sessionPromptAsync).toHaveLength(2);
    } finally {
      await session.close();
    }
  });

  it("reports command inventory failure and exposes the recovered inventory", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.commandListResponse = { error: { message: "commands temporarily unavailable" } };
    runtime.enqueueClient(openCode);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const config = { provider: "opencode" as const, cwd: "/offline/project" };
    await expect(client.listCommands(config)).resolves.toEqual([
      expect.objectContaining({ name: "compact", kind: "command" }),
      expect.objectContaining({ name: "summarize", kind: "command" }),
    ]);
    openCode.commandListResponse = {
      data: [{ name: "review", description: "Review changes", source: "command" }],
    };
    await expect(client.listCommands(config)).resolves.toEqual([
      expect.objectContaining({ name: "compact", kind: "command" }),
      expect.objectContaining({ name: "summarize", kind: "command" }),
    ]);
  });

  it("keeps history replay and provider cleanup after a completed stream", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.sessionMessagesResponse = {
      data: [
        {
          info: { id: "user-1", sessionID: "session-1", role: "user", time: { created: 1 } },
          parts: [
            {
              id: "user-part",
              sessionID: "session-1",
              messageID: "user-1",
              type: "text",
              text: "hello",
            },
          ],
        },
        {
          info: {
            id: "assistant-1",
            sessionID: "session-1",
            role: "assistant",
            providerID: "test",
            modelID: "target",
            time: { created: 2 },
          },
          parts: [
            {
              id: "assistant-part",
              sessionID: "session-1",
              messageID: "assistant-1",
              type: "text",
              text: "world",
            },
          ],
        },
      ],
    };
    runtime.enqueueClient(openCode);
    const session = await new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    }).createSession({ provider: "opencode", cwd: "/offline/project" });
    const history = [];
    try {
      for await (const event of session.streamHistory()) history.push(event);
      expect(history).toEqual([
        expect.objectContaining({
          item: { type: "user_message", text: "hello", messageId: "user-1" },
        }),
        expect.objectContaining({
          item: { type: "assistant_message", text: "world", messageId: "assistant-1" },
        }),
      ]);
    } finally {
      await session.close();
    }
    expect(runtime.acquisitions).toHaveLength(1);
    expect(runtime.acquisitions[0]?.releaseCount).toBe(1);
  });
});
