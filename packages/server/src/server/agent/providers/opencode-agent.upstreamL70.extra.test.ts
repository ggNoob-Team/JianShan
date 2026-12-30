import { describe, expect, it } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { OpenCodeAgentClient } from "./opencode-agent.js";
import {
  TestOpenCodeClient,
  TestOpenCodeHarness,
} from "./opencode/test-utils/test-opencode-harness.js";

describe("OpenCode agent additional offline contract", () => {
  it("replays a persisted completed tool call through the public history stream", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.sessionMessagesResponse = {
      data: [
        {
          info: {
            id: "assistant-tool",
            sessionID: "session-1",
            role: "assistant",
            providerID: "test",
            modelID: "target",
            time: { created: 1 },
          },
          parts: [
            {
              id: "part-tool",
              sessionID: "session-1",
              messageID: "assistant-tool",
              type: "tool",
              tool: "bash",
              callID: "call-bash",
              state: {
                status: "completed",
                input: { command: "echo hi" },
                output: "hi\n",
              },
            },
          ],
        },
      ],
    };
    runtime.enqueueClient(openCode);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession({ provider: "opencode", cwd: "/offline/project" });
    try {
      const history = [];
      for await (const event of session.streamHistory()) history.push(event);
      expect(history).toEqual([
        expect.objectContaining({
          type: "timeline",
          item: expect.objectContaining({
            type: "tool_call",
            callId: "call-bash",
            name: "bash",
            status: "completed",
          }),
        }),
      ]);
      expect(openCode.calls.sessionMessages).toEqual([
        { sessionID: "session-1", directory: "/offline/project" },
      ]);
    } finally {
      await session.close();
    }
  });

  it("deletes an ephemeral provider session after aborting it during close", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    runtime.enqueueClient(openCode);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    const session = await client.createSession(
      { provider: "opencode", cwd: "/offline/project" },
      undefined,
      { persistSession: false },
    );
    await session.close();
    await session.close();
    expect(openCode.calls.sessionAbort).toEqual([
      { sessionID: "session-1", directory: "/offline/project" },
      { sessionID: "session-1", directory: "/offline/project" },
    ]);
    expect(openCode.calls.sessionDelete).toEqual([
      { sessionID: "session-1", directory: "/offline/project" },
    ]);
    expect(runtime.acquisitions).toHaveLength(1);
    expect(runtime.acquisitions[0]?.releaseCount).toBe(2);
  });
});
