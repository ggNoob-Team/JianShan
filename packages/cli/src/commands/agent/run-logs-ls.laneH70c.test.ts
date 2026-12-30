import { Command } from "commander";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { runRunCommand, type AgentRunOptions } from "./run.js";
import { runLogsCommand } from "./logs.js";
import { listAgents } from "./ls.js";

const mocks = vi.hoisted(() => ({
  connectToDaemon: vi.fn(),
  resolveCallerAgentId: vi.fn(async () => undefined),
}));

vi.mock("../../utils/client.js", () => ({ connectToDaemon: mocks.connectToDaemon }));
vi.mock("../../utils/caller-agent.js", () => ({
  resolveCallerAgentId: mocks.resolveCallerAgentId,
}));

const daemonTarget = { kind: "endpoint" as const, host: "agent.test:6767" };
const agentId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "workspace-1";

function makeAgent(overrides: Partial<AgentSnapshotPayload> = {}): AgentSnapshotPayload {
  return {
    id: agentId,
    provider: "codex",
    title: "Build agent",
    status: "running",
    archivedAt: null,
    cwd: "/repo",
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:00:01.000Z",
    labels: { lane: "build" },
    model: "gpt-5",
    lastUserMessageAt: null,
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    ...overrides,
  };
}

function createRunClient(agent = makeAgent()) {
  return {
    fetchWorkspaces: vi.fn(async () => ({
      entries: [{ id: workspaceId, workspaceDirectory: "/repo" }],
      pageInfo: { nextCursor: null as string | null },
    })),
    createAgent: vi.fn(async () => agent),
    waitForFinish: vi.fn(async () => ({ status: "idle" as const, final: agent })),
    close: vi.fn(async () => undefined),
  };
}

const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

afterAll(() => {
  consoleLog.mockRestore();
  consoleError.mockRestore();
});

describe("agent run, logs, and ls command boundaries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates a no-wait agent with resolved workspace, provider/model, labels, and env", async () => {
    const agent = makeAgent({ title: "Nightly build" });
    const client = createRunClient(agent);
    mocks.connectToDaemon.mockResolvedValue(client);

    const options: AgentRunOptions = {
      daemonTarget,
      workspace: workspaceId,
      wait: false,
      provider: "codex/gpt-5",
      title: "Nightly build",
      env: ["MODE=ci", "EMPTY="],
      label: ["lane=build", "owner=qa"],
    };
    const result = await runRunCommand("  run checks  ", options, new Command("test"));

    expect(client.createAgent).toHaveBeenCalledWith({
      provider: "codex",
      cwd: "/repo",
      workspaceId,
      callerAgentId: undefined,
      title: "Nightly build",
      modeId: undefined,
      model: "gpt-5",
      thinkingOptionId: undefined,
      initialPrompt: "  run checks  ",
      images: undefined,
      env: { MODE: "ci", EMPTY: "" },
      labels: { lane: "build", owner: "qa" },
    });
    expect(result.data).toEqual({
      agentId,
      status: "running",
      provider: "codex",
      cwd: "/repo",
      title: "Nightly build",
    });
    expect(client.waitForFinish).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("waits in foreground and reports the final idle agent as completed", async () => {
    const created = makeAgent({ status: "running", title: "Foreground" });
    const finished = makeAgent({ status: "idle", title: "Foreground" });
    const client = createRunClient(created);
    client.waitForFinish.mockResolvedValue({ status: "idle", final: finished });
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runRunCommand(
      "run foreground",
      { daemonTarget, workspace: workspaceId, provider: "codex" },
      new Command("test"),
    );

    expect(client.waitForFinish).toHaveBeenCalledWith(agentId, 0);
    expect(result.data).toMatchObject({ agentId, status: "completed", title: "Foreground" });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("surfaces malformed label input after closing the connected client", async () => {
    const client = createRunClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runRunCommand(
        "run checks",
        {
          daemonTarget,
          workspace: workspaceId,
          provider: "codex",
          wait: false,
          label: ["missing-equals"],
        },
        new Command("test"),
      ),
    ).rejects.toMatchObject({
      code: "INVALID_LABEL",
      message: "Invalid label format: missing-equals",
    });
    expect(client.close).toHaveBeenCalledOnce();
    expect(client.createAgent).not.toHaveBeenCalled();
  });

  it("filters and sorts active agents while normalizing model and home paths", async () => {
    const previousHome = process.env.HOME;
    process.env.HOME = "/home/tester";
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-28T00:01:00.000Z"));
    try {
      const running = makeAgent({
        id: "22222222-2222-4222-8222-222222222222",
        title: null,
        status: "running",
        cwd: "/home/tester/repo",
        createdAt: "2026-12-28T00:00:03.000Z",
        model: " default ",
        labels: { lane: "build", owner: "qa" },
        effectiveThinkingOptionId: "high",
      });
      const archived = makeAgent({
        id: "33333333-3333-4333-8333-333333333333",
        status: "closed",
        cwd: "/home/tester/repo/archive",
        labels: { lane: "build", owner: "nope" },
        createdAt: "2026-12-28T00:00:04.000Z",
      });
      const client = {
        fetchAgents: vi.fn(async () => ({
          entries: [{ agent: archived }, { agent: running }],
          pageInfo: { nextCursor: null as string | null },
        })),
        close: vi.fn(async () => undefined),
      };
      const connect = vi.fn(async () => client);

      const result = await listAgents(
        {
          daemonTarget,
          label: ["lane=build", "owner=qa"],
          cwd: "/home/tester",
        },
        connect,
      );

      expect(result.data).toEqual([
        {
          id: running.id,
          archivedAt: null,
          background: false,
          backgroundWork: undefined,
          createdAt: "2026-12-28T00:00:03.000Z",
          labels: { lane: "build", owner: "qa" },
          lastUserMessageAt: null,
          shortId: running.id.slice(0, 7),
          name: "-",
          provider: "codex",
          thinking: "high",
          status: "running",
          cwd: "~/repo",
          created: "just now",
          updatedAt: "2026-12-28T00:00:01.000Z",
          waitingOn: undefined,
          workspaceId: null,
        },
      ]);
      expect(client.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    }
  });

  it("prints a filtered one-shot transcript and honors tail zero", async () => {
    const agent = makeAgent();
    const timeline = [
      {
        timestamp: "2026-12-28T00:00:01.000Z",
        item: { type: "assistant_message" as const, text: "visible", messageId: "m1" },
      },
      {
        timestamp: "2026-12-28T00:00:02.000Z",
        item: { type: "error" as const, message: "hidden error" },
      },
    ];
    const client = {
      fetchAgent: vi.fn(async () => ({ agent })),
      fetchAgentTimeline: vi.fn(async () => ({ entries: timeline })),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    await runLogsCommand(
      agentId,
      { daemonTarget, filter: "text", since: "2026-12-28T00:00:00Z" },
      new Command("test"),
    );
    expect(client.fetchAgentTimeline).toHaveBeenCalledWith(agentId, {
      direction: "tail",
      limit: 200,
      projection: "projected",
    });
    expect(consoleLog).toHaveBeenCalledOnce();
    expect(String(consoleLog.mock.calls[0]?.[0])).toContain("visible");
    expect(String(consoleLog.mock.calls[0]?.[0])).not.toContain("hidden error");

    consoleLog.mockClear();
    await runLogsCommand(agentId, { daemonTarget, tail: "0" }, new Command("test"));
    expect(consoleLog).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it("rejects an invalid logs timestamp before opening the daemon", async () => {
    await expect(
      runLogsCommand(agentId, { daemonTarget, since: "not-a-timestamp" }, new Command("test")),
    ).rejects.toMatchObject({
      code: "INVALID_TIMESTAMP",
      message: "Invalid --since value: not-a-timestamp",
    });
    expect(mocks.connectToDaemon).not.toHaveBeenCalled();
  });
});
