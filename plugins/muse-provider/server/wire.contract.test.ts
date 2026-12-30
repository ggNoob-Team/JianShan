import { describe, expect, it } from "vitest";
import {
  contextUsageSchema,
  persistenceSchema,
  sessionSchema,
  tokenUsageSchema,
  turnSchema,
} from "./wire.js";

describe("Muse session and usage wire contracts", () => {
  it("normalizes optional session history and pending requests", () => {
    expect(
      sessionSchema.parse({
        session: { sessionId: "session-1", modelId: null, providerId: "meta" },
        viewCursor: "cursor-1",
      }),
    ).toEqual({
      session: { sessionId: "session-1", modelId: null, providerId: "meta" },
      viewCursor: "cursor-1",
      pendingRequests: [],
    });
    expect(
      sessionSchema.parse({
        session: {
          sessionId: "session-1",
          modelId: "model-1",
          providerId: "meta",
          approvalMode: { mode: "onRequest" },
        },
        viewCursor: "cursor-2",
        history: { mode: "inline", items: null },
        pendingRequests: [{ kind: "approval", approvalId: "approval-1", viewCursor: "cursor-1" }],
      }),
    ).toMatchObject({
      history: { mode: "inline", items: null },
      pendingRequests: [{ kind: "approval" }],
    });
  });

  it("validates persistence and turn failure payloads", () => {
    expect(
      persistenceSchema.parse({ sessionId: "session-1", model: "model-1", thinkingOption: "high" }),
    ).toEqual({
      sessionId: "session-1",
      model: "model-1",
      thinkingOption: "high",
    });
    expect(
      turnSchema.parse({ turnId: "turn-1", error: { kind: "overloaded", message: "try again" } }),
    ).toEqual({ turnId: "turn-1", error: { kind: "overloaded", message: "try again" } });
    expect(() =>
      persistenceSchema.parse({ sessionId: "session-1", thinkingOption: "invalid" }),
    ).toThrow();
  });

  it("keeps cumulative token usage and optional context limits explicit", () => {
    expect(
      tokenUsageSchema.parse({
        cumulative: { promptTokens: 10, outputTokens: 5 },
        usage: { cachedTokens: 3 },
      }),
    ).toEqual({ cumulative: { promptTokens: 10, outputTokens: 5 }, usage: { cachedTokens: 3 } });
    expect(contextUsageSchema.parse({ usedTokens: 100 })).toEqual({ usedTokens: 100 });
    expect(contextUsageSchema.parse({ usedTokens: 100, windowTokens: 1000 })).toEqual({
      usedTokens: 100,
      windowTokens: 1000,
    });
  });
});
