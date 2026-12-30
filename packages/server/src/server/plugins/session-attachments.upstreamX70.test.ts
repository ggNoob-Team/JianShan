import pino from "pino";
import { describe, expect, test, vi } from "vitest";
import type { SessionOpenWireRequest } from "./agent-tools.js";
import { SessionAttachments, type SessionOpenPlugin } from "./session-attachments.js";

function request(): SessionOpenWireRequest {
  return {
    agentId: "agent-1",
    workspaceId: "workspace-1",
    provider: "codex",
    cwd: "/workspace",
    reason: "create",
    purpose: "interactive",
    env: {},
    title: "Agent",
    background: false,
    capabilities: {
      tools: true,
      disabledTools: [],
      appendSystemPrompt: true,
      mcpServers: true,
    },
    labels: {},
    metadata: {},
    tools: [],
    mcpServers: {},
  };
}

function plugin(
  id: string,
  instanceId: string,
  open: SessionOpenPlugin["open"],
  detached: string[],
): SessionOpenPlugin {
  return { id, instanceId, open, detach: (agentId) => detached.push(`${id}:${agentId}`) };
}

describe("upstream session attachment lifecycle", () => {
  test("attaches tools only after launch and removes pending tools on launch failure", async () => {
    const detached: string[] = [];
    const open = vi.fn(async (input: SessionOpenWireRequest) => ({
      ...input,
      tools: [{ name: "inspect", title: "Inspect", description: "Inspect files", inputSchema: {} }],
    }));
    const plugins = [plugin("alpha", "instance-1", open, detached)];
    const attachments = new SessionAttachments(
      {
        sessionOpenPlugins: () => plugins,
        detachEverywhere: (agentId) => detached.push(`all:${agentId}`),
      },
      pino({ level: "silent" }),
    );

    const opened = await attachments.open(request());
    expect(opened.tools).toMatchObject([
      { name: "inspect", pluginId: "alpha", pluginInstanceId: "instance-1" },
    ]);
    expect(attachments.tools("agent-1")).toHaveLength(1);
    attachments.launchFailed("agent-1");
    expect(attachments.tools("agent-1")).toEqual([]);
    expect(detached).toEqual(["all:agent-1", "all:agent-1"]);
    expect(open).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: "create", tools: [] }),
    );
  });

  test("refreshes only changed plugin instances, marks stale launches, and disables failed tools", async () => {
    const detached: string[] = [];
    let currentInstance = "instance-1";
    let shouldFail = false;
    const open = vi.fn(async (input: SessionOpenWireRequest) => {
      if (shouldFail) throw new Error("plugin refresh failed");
      return {
        ...input,
        env: { ...input.env, REFRESHED: currentInstance },
        tools: [
          { name: "inspect", title: "Inspect", description: "Inspect files", inputSchema: {} },
        ],
      };
    });
    const plugins = { list: [plugin("alpha", currentInstance, open, detached)] };
    const attachments = new SessionAttachments(
      {
        sessionOpenPlugins: () => plugins.list,
        detachEverywhere: (agentId) => detached.push(`all:${agentId}`),
      },
      pino({ level: "silent" }),
    );
    await attachments.open(request());
    attachments.launched("agent-1");

    currentInstance = "instance-2";
    plugins.list = [plugin("alpha", currentInstance, open, detached)];
    const refreshed = await attachments.refresh("agent-1", {
      reservedToolNames: async () => new Set(),
      agentFacts: async () => ({
        workspaceId: "workspace-1",
        title: "Agent",
        background: false,
        labels: {},
        metadata: {},
      }),
    });
    expect(refreshed).toEqual({ stale: true });
    expect(attachments.tools("agent-1")).toMatchObject([{ pluginInstanceId: "instance-2" }]);

    shouldFail = true;
    currentInstance = "instance-3";
    plugins.list = [plugin("alpha", currentInstance, open, detached)];
    const failed = await attachments.refresh("agent-1", {
      reservedToolNames: async () => new Set(),
      agentFacts: async () => ({
        workspaceId: "workspace-1",
        title: "Agent",
        background: false,
        labels: {},
        metadata: {},
      }),
    });
    expect(failed).toEqual({ stale: true });
    expect(attachments.tools("agent-1")).toEqual([]);
    expect(open).toHaveBeenCalledTimes(3);
  });

  test("close detaches every plugin and makes a late refresh a no-op", async () => {
    const detached: string[] = [];
    const plugins = [
      plugin("alpha", "instance-1", async (input) => ({ ...input, tools: [] }), detached),
    ];
    const attachments = new SessionAttachments(
      {
        sessionOpenPlugins: () => plugins,
        detachEverywhere: (agentId) => detached.push(`all:${agentId}`),
      },
      pino({ level: "silent" }),
    );
    await attachments.open(request());
    attachments.launched("agent-1");
    attachments.close("agent-1");
    expect(detached).toEqual(["all:agent-1", "all:agent-1"]);
    await expect(
      attachments.refresh("agent-1", {
        reservedToolNames: async () => new Set(),
        agentFacts: async () => ({
          workspaceId: "workspace-1",
          title: "Agent",
          background: false,
          labels: {},
          metadata: {},
        }),
      }),
    ).resolves.toEqual({ stale: false });
  });
});
