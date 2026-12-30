import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMode } from "@getpaseo/protocol/agent-types";
import { runDetachCommand } from "./detach.js";
import { runModeCommand } from "./mode.js";
import { runReloadCommand } from "./reload.js";
import { runWaitCommand } from "./wait.js";

const mocks = vi.hoisted(() => ({
  connectToDaemon: vi.fn(),
  getDaemonHost: vi.fn(() => "ws://example.test:6767"),
  fetchAgentTimelineItems: vi.fn(),
  formatAgentActivityTranscript: vi.fn(),
}));

vi.mock("../../utils/client.js", () => ({
  connectToDaemon: mocks.connectToDaemon,
  getDaemonHost: mocks.getDaemonHost,
  resolveAgentId: (value: string, agents: Array<{ id: string; name?: string | null }>) => {
    const exact = agents.find((agent) => agent.id === value || agent.name === value);
    if (exact) return exact.id;
    const matches = agents.filter((agent) => agent.id.startsWith(value));
    return matches.length === 1 ? matches[0]?.id : undefined;
  },
  matchAgents: () => [],
}));

vi.mock("./logs.js", () => ({
  fetchAgentTimelineItems: mocks.fetchAgentTimelineItems,
  formatAgentActivityTranscript: mocks.formatAgentActivityTranscript,
}));

const daemonTarget = { kind: "endpoint" as const, host: "example.test:6767" };
const agentId = "11111111-1111-4111-8111-111111111111";
const agent = {
  id: agentId,
  name: "build-agent",
  availableModes: [
    { id: "plan", label: "Plan", description: "Inspect before editing" },
    { id: "full", label: "Full access", description: "Edit without prompts" },
  ] satisfies AgentMode[],
};

function createClient() {
  return {
    fetchAgent: vi.fn(
      async (_input: { agentId: string }): Promise<{ agent: typeof agent } | null> => ({ agent }),
    ),
    fetchAgents: vi.fn(async () => ({
      entries: [{ agent }],
      pageInfo: { nextCursor: null },
    })),
    setAgentMode: vi.fn(async () => undefined),
    detachAgent: vi.fn(async () => undefined),
    refreshAgent: vi.fn(
      async (): Promise<{ agentId: string; timelineSize?: number }> => ({
        agentId,
        timelineSize: 4,
      }),
    ),
    waitForFinish: vi.fn(),
    close: vi.fn(async () => undefined),
  };
}

describe("agent CLI behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDaemonHost.mockReturnValue("ws://example.test:6767");
    mocks.fetchAgentTimelineItems.mockResolvedValue([]);
    mocks.formatAgentActivityTranscript.mockReturnValue("");
  });

  it("lists an agent's modes with stable user-facing fields", async () => {
    const client = createClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runModeCommand(
      agentId,
      undefined,
      { daemonTarget, list: true },
      new Command("test"),
    );

    expect(result).toMatchObject({
      type: "list",
      data: [
        { id: "plan", label: "Plan", description: "Inspect before editing" },
        { id: "full", label: "Full access", description: "Edit without prompts" },
      ],
    });
    expect(client.setAgentMode).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("trims and sets a mode after resolving an agent id", async () => {
    const client = createClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runModeCommand(
      "1111111",
      "  plan  ",
      { daemonTarget },
      new Command("test"),
    );

    expect(client.setAgentMode).toHaveBeenCalledWith(agentId, "plan");
    expect(result.data).toEqual({ agentId: agentId.slice(0, 7), mode: "plan" });
  });

  it("rejects a missing mode before opening a daemon connection", async () => {
    await expect(
      runModeCommand(agentId, "   ", { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "MISSING_ARGUMENT",
      message: "Mode argument required unless --list is specified",
    });
    expect(mocks.connectToDaemon).not.toHaveBeenCalled();
  });

  it("wraps mode operation failures and still closes the client", async () => {
    const client = createClient();
    client.setAgentMode.mockRejectedValue(new Error("provider rejected mode"));
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runModeCommand(agentId, "plan", { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "MODE_OPERATION_FAILED",
      message: "Failed to set mode: provider rejected mode",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("detaches an agent by unique prefix and reports the resolved id", async () => {
    const client = createClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runDetachCommand("1111111", { daemonTarget }, new Command("test"));

    expect(client.detachAgent).toHaveBeenCalledWith(agentId);
    expect(result.data).toEqual({ agentId, status: "detached" });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("returns an actionable not-found error for detach", async () => {
    const client = createClient();
    client.fetchAgent.mockResolvedValue(null);
    client.fetchAgents.mockResolvedValue({ entries: [], pageInfo: { nextCursor: null } });
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runDetachCommand("missing", { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "AGENT_NOT_FOUND",
      message: "Agent not found: missing",
    });
    expect(client.detachAgent).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("reloads an agent and defaults an omitted timeline size to zero", async () => {
    const client = createClient();
    client.refreshAgent.mockResolvedValue({ agentId, timelineSize: undefined });
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runReloadCommand("build-agent", { daemonTarget }, new Command("test"));

    expect(client.refreshAgent).toHaveBeenCalledWith(agentId);
    expect(result.data).toEqual({ agentId, status: "reloaded", timelineSize: 0 });
  });

  it("converts reload transport failures to a command error", async () => {
    const client = createClient();
    client.refreshAgent.mockRejectedValue(new Error("refresh unavailable"));
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runReloadCommand(agentId, { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "RELOAD_FAILED",
      message: "Failed to reload agent: refresh unavailable",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("reports permission waits without trying to fetch activity", async () => {
    const client = createClient();
    client.waitForFinish.mockResolvedValue({
      status: "permission",
      final: { pendingPermissions: [{ kind: "shell" }] },
    });
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runWaitCommand(agentId, { daemonTarget }, new Command("test"));

    expect(result.data).toEqual({
      agentId,
      status: "permission",
      message: "Agent is waiting for permission: shell",
    });
    expect(mocks.fetchAgentTimelineItems).not.toHaveBeenCalled();
  });

  it("includes a recent activity preview when a timed wait expires", async () => {
    const client = createClient();
    client.waitForFinish.mockResolvedValue({ status: "timeout", final: { id: agentId } });
    mocks.fetchAgentTimelineItems.mockResolvedValue([
      { type: "assistant_message", text: "still working" },
    ]);
    mocks.formatAgentActivityTranscript.mockReturnValue("assistant: still working");
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runWaitCommand(
      agentId,
      { daemonTarget, timeout: "1s" },
      new Command("test"),
    );

    expect(client.waitForFinish).toHaveBeenCalledWith(agentId, 1000);
    expect(result.data).toEqual({
      agentId,
      status: "timeout",
      message:
        "Agent did not finish within 1 second. Run `paseo wait 11111111-1111-4111-8111-111111111111` again to keep waiting.\nLast 5 activity items:\nstill working",
    });
    expect(mocks.fetchAgentTimelineItems).toHaveBeenCalledWith(client, agentId, {
      timeoutMs: 2000,
    });
  });

  it("rejects invalid wait timeouts before connecting", async () => {
    await expect(
      runWaitCommand(agentId, { daemonTarget, timeout: "0s" }, new Command("test")),
    ).rejects.toMatchObject({
      code: "INVALID_TIMEOUT",
      message: "Invalid timeout value",
      details: "Timeout must be positive",
    });
    expect(mocks.connectToDaemon).not.toHaveBeenCalled();
  });
});
