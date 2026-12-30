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

const config = (cwd = "/tmp/project"): AgentSessionConfig => ({
  provider: "opencode",
  cwd,
  model: "test/target",
});

describe("OpenCode legacy public client behavior", () => {
  it("resolves unattended create configuration and lists the auto-accept feature", async () => {
    const runtime = new TestOpenCodeHarness();
    const client = createClient(runtime);
    expect(
      client.resolveCreateConfig({
        provider: "opencode",
        providerOptions: undefined,
        requestedMode: "full-access",
        parent: null,
        unattended: false,
        availableModes: [{ id: "build", label: "Build" }],
      }),
    ).toEqual({ modeId: "build", providerOptions: { auto_accept: true } });
    expect(
      client.isCreateConfigUnattended({
        modeId: null,
        config: config("/tmp"),
        availableModes: [],
      }),
    ).toBe(false);
  });

  it("fetches an offline catalog and releases its injected server acquisition", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.providerListResponse = {
      data: {
        connected: ["test"],
        all: [
          {
            id: "test",
            name: "Test Provider",
            source: "api",
            models: {
              target: {
                name: "Target",
                variants: { fast: {} },
                limit: { context: 32000 },
              },
            },
          },
        ],
      },
    };
    openCode.appAgentsResponse = {
      data: [
        { id: "build", name: "Build", description: "Implementation", mode: "primary" },
        { id: "hidden", name: "Hidden", mode: "subagent", hidden: true },
      ],
    };
    runtime.enqueueClient(openCode);
    const client = createClient(runtime);

    await expect(
      client.fetchCatalog({ scope: "workspace", cwd: "/tmp/project", force: true }),
    ).resolves.toEqual({
      models: [
        expect.objectContaining({
          provider: "opencode",
          id: "test/target",
          label: "Target",
          metadata: expect.objectContaining({ contextWindowMaxTokens: 32000 }),
          defaultThinkingOptionId: "default",
          thinkingOptions: expect.arrayContaining([
            { id: "default", label: "Default", isDefault: true },
            { id: "fast", label: "fast" },
          ]),
        }),
      ],
      modes: [
        expect.objectContaining({ id: "Build", label: "Build", description: "Implementation" }),
      ],
    });
    expect(runtime.acquisitions).toHaveLength(1);
    expect(runtime.acquisitions[0]?.kind).toBe("new");
    expect(runtime.acquisitions[0]?.releaseCount).toBe(1);
    expect(openCode.calls.providerList).toEqual([{ directory: "/tmp/project" }]);
  });

  it("lists commands, archives native sessions, and reports provider errors", async () => {
    const runtime = new TestOpenCodeHarness();
    const commandClient = new TestOpenCodeClient();
    commandClient.commandListResponse = {
      data: [{ name: "review", description: "Review changes", source: "command" }],
    };
    const archiveClient = new TestOpenCodeClient();
    const unarchiveClient = new TestOpenCodeClient();
    runtime.enqueueClient(commandClient);
    runtime.enqueueClient(archiveClient);
    runtime.enqueueClient(unarchiveClient);
    runtime.enqueueClient(new TestOpenCodeClient());
    const client = createClient(runtime);

    await expect(client.listCommands(config())).resolves.toEqual([
      {
        name: "compact",
        description: "Compact the current session",
        argumentHint: "",
        kind: "command",
      },
      {
        name: "summarize",
        description: "Compact the current session",
        argumentHint: "",
        kind: "command",
      },
      {
        name: "review",
        description: "Review changes",
        argumentHint: "",
        kind: "command",
      },
    ]);
    const handle = {
      provider: "opencode" as const,
      sessionId: "session-1",
      metadata: { cwd: "/tmp/project" },
    };
    await client.archiveNativeSession(handle);
    await client.unarchiveNativeSession(handle);
    expect(archiveClient.calls.sessionUpdate).toEqual([
      {
        sessionID: "session-1",
        directory: "/tmp/project",
        time: { archived: expect.any(Number) },
      },
    ]);
    expect(unarchiveClient.calls.sessionUpdate).toEqual([
      { sessionID: "session-1", directory: "/tmp/project", time: { archived: 0 } },
    ]);
    await expect(
      client.fetchCatalog({ scope: "workspace", cwd: "/tmp/project", force: false }),
    ).rejects.toThrow();
  });
});
