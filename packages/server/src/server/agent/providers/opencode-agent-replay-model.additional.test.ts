import { describe, expect, test } from "vitest";

import { __openCodeInternals } from "./opencode-agent.js";

describe("OpenCode replay and model boundaries", () => {
  test("hides a compaction summary, preserves the compaction marker, and resumes after a new user turn", async () => {
    const timeline = await __openCodeInternals.buildOpenCodeSessionTimeline([
      {
        info: {
          id: "user-compact",
          sessionID: "session-1",
          role: "user",
          agent: "build",
          model: { providerID: "openai", modelID: "gpt-5" },
          time: { created: 100 },
        },
        parts: [
          {
            id: "compact-part",
            sessionID: "session-1",
            messageID: "user-compact",
            type: "compaction",
            auto: false,
          },
        ],
      },
      {
        info: {
          id: "assistant-summary",
          sessionID: "session-1",
          role: "assistant",
          parentID: "user-compact",
          modelID: "gpt-5",
          providerID: "openai",
          mode: "build",
          agent: "build",
          path: { cwd: "/tmp", root: "/tmp" },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          summary: true,
          time: { created: 101 },
        },
        parts: [
          {
            id: "summary-text",
            sessionID: "session-1",
            messageID: "assistant-summary",
            type: "text",
            text: "hidden",
          },
        ],
      },
      {
        info: {
          id: "user-next",
          sessionID: "session-1",
          role: "user",
          agent: "build",
          model: { providerID: "openai", modelID: "gpt-5" },
          time: { created: 102 },
        },
        parts: [
          {
            id: "user-text",
            sessionID: "session-1",
            messageID: "user-next",
            type: "text",
            text: "Continue",
          },
        ],
      },
      {
        info: {
          id: "assistant-next",
          sessionID: "session-1",
          role: "assistant",
          parentID: "user-next",
          modelID: "gpt-5",
          providerID: "openai",
          mode: "build",
          agent: "build",
          path: { cwd: "/tmp", root: "/tmp" },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 103 },
        },
        parts: [
          {
            id: "assistant-text",
            sessionID: "session-1",
            messageID: "assistant-next",
            type: "text",
            text: "Done",
          },
        ],
      },
    ]);

    expect(timeline).toEqual([
      { type: "compaction", status: "completed", trigger: "manual" },
      { type: "user_message", text: "Continue", messageId: "user-next" },
      { type: "assistant_message", text: "Done", messageId: "assistant-next" },
    ]);
  });

  test("uses API-source models for context lookup but excludes disconnected non-API providers", () => {
    const providers = {
      connected: ["local"],
      all: [
        { id: "local", models: { alpha: { limit: { context: 1000 } } } },
        { id: "subscription", source: "api", models: { beta: { limit: { context: 2000 } } } },
        { id: "offline", source: "env", models: { gamma: { limit: { context: 3000 } } } },
      ],
    };

    expect(__openCodeInternals.buildOpenCodeModelContextWindowLookup(providers)).toEqual(
      new Map([
        ["local/alpha", 1000],
        ["subscription/beta", 2000],
      ]),
    );
    expect(
      __openCodeInternals.resolveOpenCodeSelectedModelContextWindow(providers, "subscription/beta"),
    ).toBe(2000);
    expect(
      __openCodeInternals.resolveOpenCodeSelectedModelContextWindow(providers, "offline/gamma"),
    ).toEqual(undefined);
  });
});
