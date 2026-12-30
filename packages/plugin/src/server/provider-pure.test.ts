import { describe, expect, it } from "vitest";
import {
  PROVIDER_CAPABILITIES,
  ProviderEventSchema,
  ProviderInputSchema,
  isProviderCapability,
  negotiateProviderCapabilities,
  requireProviderCapabilities,
  requiredProviderCapabilities,
  type ProviderInput,
  type ProviderSessionConfig,
} from "./provider.js";

describe("provider capability negotiation", () => {
  it("keeps offered order, removes duplicates, and ignores unknown capabilities", () => {
    expect(
      negotiateProviderCapabilities(
        ["session.list", "unknown", "prompt.message", "session.list", "prompt.message"],
        ["prompt.message", "session.list", "also-unknown"],
      ),
    ).toEqual(["session.list", "prompt.message"]);
  });

  it("recognizes only capabilities in the published protocol list", () => {
    expect(isProviderCapability(PROVIDER_CAPABILITIES[0])).toBe(true);
    expect(isProviderCapability("provider.future_capability")).toBe(false);
  });
});

describe("required provider capabilities", () => {
  const sessionConfig: ProviderSessionConfig = {
    cwd: "/repo",
    env: {},
    mcpServers: {},
    settings: {},
    persist: true,
  };

  interface CapabilityCase {
    name: string;
    input: ProviderInput;
    expected: readonly string[];
  }

  const cases: CapabilityCase[] = [
    { name: "catalog", input: { type: "catalog", requestId: "catalog" }, expected: [] },
    {
      name: "sessions",
      input: { type: "sessions", requestId: "sessions" },
      expected: ["session.list"],
    },
    {
      name: "persistent open",
      input: {
        type: "session.open",
        requestId: "open",
        sessionId: "session",
        config: sessionConfig,
        persistence: { version: 1, data: { token: "x" } },
        history: "skip",
      },
      expected: ["session.persistence"],
    },
    {
      name: "steering image prompt with schema",
      input: {
        type: "session.prompt",
        sessionId: "session",
        prompt: {
          clientMessageId: "message",
          delivery: "steer",
          input: {
            type: "message",
            content: [
              { type: "text", text: "hello" },
              { type: "image", data: "base64", mimeType: "image/png" },
            ],
          },
          outputSchema: { type: "object" },
        },
      },
      expected: ["prompt.steer", "prompt.message", "prompt.image", "prompt.output_schema"],
    },
    {
      name: "both revert",
      input: {
        type: "session.revert",
        requestId: "revert",
        sessionId: "session",
        token: "token",
        scope: "both",
      },
      expected: ["session.revert.both"],
    },
    {
      name: "close",
      input: { type: "session.close", requestId: "close", sessionId: "session" },
      expected: [],
    },
  ];

  it.each(cases)("derives requirements for $name", ({ input, expected }) => {
    expect(requiredProviderCapabilities(input)).toEqual(expected);
  });

  it("requires the complete negotiated capability set", () => {
    const input: ProviderInput = {
      type: "session.prompt",
      sessionId: "session",
      prompt: {
        clientMessageId: "message",
        delivery: "auto",
        input: { type: "command", name: "review", arguments: "" },
      },
    };

    expect(() => requireProviderCapabilities(["prompt.command"], input)).not.toThrow();
    expect(() => requireProviderCapabilities([], input)).toThrow(
      "Provider does not support prompt.command",
    );
  });
});

describe("provider wire schemas", () => {
  it("accepts a complete session open input and preserves its JSON payload", () => {
    const input = {
      type: "session.open",
      requestId: "open",
      sessionId: "session",
      config: {
        cwd: "/repo",
        env: { MODE: "test" },
        mcpServers: {
          local: { type: "stdio", command: "node", args: ["server.js"], alwaysLoad: true },
        },
        settings: { safe: true },
        toolPolicy: { preapproved: [{ kind: "mcp", server: "local", tool: "list" }] },
        persist: true,
      },
      persistence: { version: 1, data: { session: "old" } },
      history: "replay",
    };

    expect(ProviderInputSchema.parse(input)).toEqual(input);
  });

  it("rejects unknown top-level fields and malformed identifiers", () => {
    expect(() =>
      ProviderInputSchema.parse({ type: "catalog", requestId: "", extra: true }),
    ).toThrow();
    expect(
      ProviderInputSchema.parse({ type: "catalog", requestId: "catalog", extra: true }),
    ).toMatchObject({
      type: "catalog",
      requestId: "catalog",
    });
  });

  it("accepts representative events and rejects invalid event discriminators", () => {
    expect(
      ProviderEventSchema.parse({
        type: "session.prompt_result",
        sessionId: "session",
        clientMessageId: "message",
        result: { type: "completed" },
      }),
    ).toEqual({
      type: "session.prompt_result",
      sessionId: "session",
      clientMessageId: "message",
      result: { type: "completed" },
    });
    expect(() =>
      ProviderEventSchema.parse({ type: "session.unknown", sessionId: "session" }),
    ).toThrow();
  });
});
