import { getEventListeners } from "node:events";
import { setImmediate } from "node:timers/promises";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import type { HostDirectory, HostSummary } from "@getpaseo/protocol/hosts";
import type {
  AgentSnapshotPayload,
  LocalJobSnapshot,
  LocalRuntimeSnapshot,
} from "@getpaseo/protocol/messages";
import { expect, test, vi } from "vitest";
import { z } from "zod";
import { buildStoredAgentPayload } from "../agent-projections.js";
import {
  createHostObservationResolver,
  createHostResolver,
  createToolHosts,
  HostOperationRejectedError,
  withHostClientName,
  type ToolHosts,
} from "./index.js";

const remote = "destination";
const local = "origin";
const timestamp = "2026-01-01T00:00:00.000Z";
const idle: AgentSnapshotPayload = buildStoredAgentPayload(
  {
    id: "agent-full-id",
    provider: "codex",
    cwd: "/fixture",
    workspaceId: "ws-fixture",
    labels: {},
    metadata: {},
    lastStatus: "idle",
    lastModeId: "auto",
    createdAt: timestamp,
    updatedAt: timestamp,
  },
  ["codex"],
  (_provider, own) => own ?? {},
);
const runtime: LocalRuntimeSnapshot = {
  platform: "linux",
  arch: "x64",
  capabilities: ["local.jobs"],
  workspaces: [{ workspaceId: "ws-fixture", title: "Fixture", cwd: "/fixture" }],
};
const running: LocalJobSnapshot = {
  jobId: "job-1",
  workspaceId: "ws-fixture",
  command: "synthetic-task",
  args: [],
  status: "running",
  startedAt: timestamp,
  finishedAt: null,
  exitCode: null,
  signal: null,
  outputTail: ["pending"],
  error: null,
};
const pageInfo = { nextCursor: null, prevCursor: null, hasMore: false };
const unexpected = async (): Promise<never> => {
  throw new Error("Unexpected local operation");
};
function resolver(
  hosts: ToolHosts,
  options: Partial<
    Pick<Parameters<typeof createHostResolver>[0], "callerAgentId" | "lockedCwd" | "callerPolicy">
  > = {},
) {
  return createHostResolver({
    serverId: local,
    hosts: () => hosts,
    caller: () => null,
    callerPolicy: { assertMutableLabels() {} },
    local: {
      createAgent: unexpected,
      createWorkspace: unexpected,
      listWorkspaces: unexpected,
      inspectWorkspace: unexpected,
      updateWorkspace: unexpected,
      sendPrompt: unexpected,
      getStatus: unexpected,
      getActivity: unexpected,
      listAgents: unexpected,
      inspectLocalRuntime: unexpected,
      startLocalJob: unexpected,
      getLocalJob: unexpected,
      cancelLocalJob: unexpected,
      waitLocalJob: unexpected,
    },
    ...options,
  });
}
function observation(hosts: ToolHosts) {
  return createHostObservationResolver({
    serverId: local,
    hosts: () => hosts,
    local: { wait: unexpected, observe: unexpected },
    deviceRegistrationId: "selected",
    clientName: "guest",
  });
}
function gate() {
  let resolve: () => void = () => {
    throw new Error("Gate was not initialized");
  };
  const promise = new Promise<void>((done) => {
    resolve = () => {
      done();
    };
  });
  return { promise, resolve };
}

type Link = Parameters<typeof createToolHosts>[0];
const envelope = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello") }),
  z.object({
    type: z.literal("session"),
    message: z.object({ type: z.string(), requestId: z.string().optional() }).passthrough(),
  }),
]);
type Request = Extract<z.infer<typeof envelope>, { type: "session" }>["message"];
type Reply = (message: object) => void;

// Only the other end of the connected-host route is synthetic. The client owns
// request IDs, correlation, subscription lifetimes and disconnect handling.
function link(
  receive: (request: Request, reply: Reply) => void = (request) => {
    throw new Error(`Unexpected RPC: ${request.type}`);
  },
  features: Record<string, boolean> = { localJobs: true },
) {
  const directory: HostDirectory = { self: { serverId: local, label: "Origin" }, hosts: [] };
  const listAll = vi.fn<Link["listAll"]>(async () => directory);
  const sharedDevices = vi.fn<Link["sharedDevices"]>(async () => []);
  const closed: string[] = [];
  const requests: Request[] = [];
  const openRoute = vi.fn<Link["openRoute"]>(async (input) => {
    const reply: Reply = (message) => {
      void input.frame(JSON.stringify({ type: "session", message }));
    };
    return {
      send(data: string | Uint8Array) {
        const packet = envelope.parse(
          JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data)),
        );
        if (packet.type === "hello") {
          reply({
            type: "status",
            payload: {
              status: "server_info",
              serverId: input.serverId,
              hostname: null,
              version: null,
              features,
            },
          });
          return;
        }
        requests.push(packet.message);
        receive(packet.message, reply);
      },
      close() {
        closed.push(input.scopeId);
      },
    };
  });
  const hosts = createToolHosts({ openRoute, listAll, sharedDevices }, [
    "workspace.read",
    "daemon.read",
  ]);
  function route(index = 0) {
    const call = openRoute.mock.calls[index];
    if (!call) throw new Error(`Missing route ${index}`);
    return call[0];
  }
  return { hosts, route, openRoute, listAll, directory, sharedDevices, closed, requests };
}

test("concurrent personal and shared calls isolate authority, request scopes and cleanup", async () => {
  const wire = link();
  const hosts = withHostClientName(wire.hosts, "owner");
  const api = resolver(hosts);
  await expect(api.directory()).resolves.toEqual(wire.directory);
  await expect(hosts.sharedDevices?.("guest")).resolves.toEqual([]);
  expect(wire.sharedDevices.mock.calls).toEqual([["guest"]]);
  const holding = gate();
  const started = gate();
  const controller = new AbortController();
  const personal = hosts.use(
    remote,
    async (client) => {
      started.resolve();
      await holding.promise;
      return client.getLastServerInfoMessage()?.serverId;
    },
    controller.signal,
    "impersonator",
  );
  await started.promise;
  const first = wire.route();
  try {
    await expect(
      api.use(remote, async (_host, client) => client?.getLastServerInfoMessage()?.serverId, {
        registrationId: "selected",
        clientName: "guest",
      }),
    ).resolves.toBe(remote);
    const second = wire.route(1);
    const common = {
      serverId: remote,
      sourceId: "mcp",
      originSessionId: "mcp",
      manageSources: true,
      permissions: ["workspace.read", "daemon.read"],
    };
    expect(first).toMatchObject({
      ...common,
      clientName: "owner",
      deviceRegistrationId: undefined,
    });
    expect(second).toMatchObject({
      ...common,
      clientName: "guest",
      deviceRegistrationId: "selected",
    });
    expect(second.scopeId).not.toBe(first.scopeId);
    expect(second.signal.aborted).toBe(true);
    expect(first.signal.aborted).toBe(false);
    expect(wire.closed).toEqual([second.scopeId]);
  } finally {
    holding.resolve();
  }
  await expect(personal).resolves.toBe(remote);
  expect(wire.closed).toEqual([wire.route(1).scopeId, first.scopeId]);
  expect(first.signal.aborted).toBe(true);
  expect(getEventListeners(controller.signal, "abort")).toEqual([]);
});

test("refuses self-routing a shared device and local-only callers before opening any link", async () => {
  const wire = link();
  const action = vi.fn(async () => "should not dispatch");
  await expect(
    resolver(wire.hosts).use(undefined, action, { registrationId: "selected" }),
  ).rejects.toThrow("Shared device cannot target the calling daemon");
  await expect(resolver(wire.hosts, { lockedCwd: "/locked" }).use(remote, action)).rejects.toThrow(
    "This caller is restricted to its local working directory",
  );
  const controller = new AbortController();
  const reason = new Error("request abandoned");
  controller.abort(reason);
  await expect(wire.hosts.use(remote, action, controller.signal)).rejects.toBe(reason);
  expect(wire.openRoute.mock.calls).toEqual([]);
  expect(action.mock.calls).toEqual([]);
  expect(getEventListeners(controller.signal, "abort")).toEqual([]);
});

test("admission denial preserves the authority error and a new route retries only the unsent operation", async () => {
  const wire = link();
  const denial = Object.assign(new Error("grant revoked"), { code: "permission_denied" });
  wire.openRoute.mockRejectedValueOnce(denial);
  const action = vi.fn(async () => "admitted");
  await expect(wire.hosts.use(remote, action)).rejects.toMatchObject({
    name: "HostOperationRejectedError",
    code: "permission_denied",
    message: "grant revoked",
    cause: denial,
  });
  expect(action.mock.calls).toEqual([]);
  expect(wire.route().signal.aborted).toBe(true);
  await expect(wire.hosts.use(remote, action)).resolves.toBe("admitted");
  expect(action).toHaveBeenCalledTimes(1);
  expect(wire.closed).toEqual([wire.route(1).scopeId]);
});

test("abort while establishing a route closes the late handle without sending a hello", async () => {
  const wire = link();
  const opening = gate();
  const resume = gate();
  const closed = gate();
  const send = vi.fn();
  const close = vi.fn(closed.resolve);
  wire.openRoute.mockImplementationOnce(async () => {
    opening.resolve();
    await resume.promise;
    return { send, close };
  });
  const controller = new AbortController();
  const action = vi.fn(async () => "unexpected");
  const result = expect(wire.hosts.use(remote, action, controller.signal)).rejects.toBeInstanceOf(
    HostOperationRejectedError,
  );
  await opening.promise;
  controller.abort();
  resume.resolve();
  await Promise.all([result, closed.promise]);
  expect(wire.route().signal.aborted).toBe(true);
  expect(close).toHaveBeenCalledTimes(1);
  expect(send.mock.calls).toEqual([]);
  expect(action.mock.calls).toEqual([]);
  expect(getEventListeners(controller.signal, "abort")).toEqual([]);
});

test("job wait survives an out-of-order cancel response and returns the final output, not the earlier running job", async () => {
  const waiting = gate();
  const canceled: LocalJobSnapshot = {
    ...running,
    status: "canceled",
    finishedAt: "2026-01-01T00:00:03.000Z",
    signal: 15,
    outputTail: ["pending", "stopped"],
  };
  let pending: string | undefined;
  const wire = link((request, reply) => {
    const { type, requestId } = request;
    switch (type) {
      case "local.runtime.inspect.request":
        reply({ type: "local.runtime.inspect.response", payload: { requestId, runtime } });
        break;
      case "local.job.start.request":
        reply({ type: "local.job.start.response", payload: { requestId, job: running } });
        break;
      case "local.job.get.request":
        reply({
          type: "local.job.get.response",
          payload: { requestId, job: running, error: null },
        });
        break;
      case "local.job.wait.request":
        pending = requestId;
        waiting.resolve();
        break;
      case "local.job.cancel.request":
        reply({
          type: "local.job.cancel.response",
          payload: { requestId, job: { ...canceled, outputTail: ["pending"] }, error: null },
        });
        reply({
          type: "local.job.wait.response",
          payload: { requestId: pending, job: canceled, error: null },
        });
        break;
      default:
        throw new Error(`Unexpected job request: ${type}`);
    }
  });
  const job = { jobId: running.jobId };
  const start = { workspaceId: running.workspaceId, command: running.command };
  await resolver(wire.hosts).use(remote, async (host) => {
    await expect(host.inspectLocalRuntime({}, {})).resolves.toEqual({
      content: [],
      structuredContent: runtime,
    });
    await expect(host.startLocalJob(start, {})).resolves.toEqual({
      content: [],
      structuredContent: running,
    });
    await expect(host.getLocalJob(job, {})).resolves.toEqual({
      content: [],
      structuredContent: running,
    });
    const result = host.waitLocalJob({ ...job, timeoutMs: 2500 }, {});
    await waiting.promise;
    await expect(host.cancelLocalJob(job, {})).resolves.toEqual({
      content: [],
      structuredContent: { ...canceled, outputTail: ["pending"] },
    });
    await expect(result).resolves.toEqual({ content: [], structuredContent: canceled });
  });
  expect(wire.requests.map(({ requestId: _requestId, ...message }) => message)).toEqual([
    { type: "local.runtime.inspect.request" },
    { type: "local.job.start.request", ...start, args: [] },
    { type: "local.job.get.request", ...job },
    { type: "local.job.wait.request", ...job, timeoutMs: 2500 },
    { type: "local.job.cancel.request", ...job },
  ]);
  expect(new Set(wire.requests.map((request) => request.requestId)).size).toBe(5);
  expect(wire.closed).toEqual([wire.route().scopeId]);
});

test("older destinations refuse every job operation locally rather than issuing unsupported RPCs", async () => {
  const wire = link(undefined, {});
  const job = { jobId: "missing" };
  await resolver(wire.hosts).use(remote, async (host) => {
    await expect(host.inspectLocalRuntime({}, {})).rejects.toThrow(
      "Update the target daemon to inspect local runtimes.",
    );
    await expect(host.startLocalJob({ workspaceId: "w", command: "fixture" }, {})).rejects.toThrow(
      "Update the target daemon to run local jobs.",
    );
    await expect(host.getLocalJob(job, {})).rejects.toThrow(
      "Update the target daemon to read local jobs.",
    );
    await expect(host.cancelLocalJob(job, {})).rejects.toThrow(
      "Update the target daemon to cancel local jobs.",
    );
    await expect(host.waitLocalJob(job, {})).rejects.toThrow(
      "Update the target daemon to wait for local jobs.",
    );
  });
  expect(wire.requests).toEqual([]);
});

test("job errors override stale snapshots; missing records are distinguished from a retryable wait error", async () => {
  const wire = link();
  const job = { jobId: running.jobId };
  await resolver(wire.hosts).use(remote, async (host, client) => {
    if (!client) throw new Error("Expected routed client");
    const get = vi
      .spyOn(client, "getLocalJob")
      .mockResolvedValueOnce({ job: running, error: "grant expired" })
      .mockResolvedValueOnce({ job: null, error: null });
    const cancel = vi
      .spyOn(client, "cancelLocalJob")
      .mockResolvedValueOnce({ job: null, error: null })
      .mockResolvedValueOnce({ job: running, error: "cancel denied" });
    const wait = vi
      .spyOn(client, "waitLocalJob")
      .mockResolvedValueOnce({ job: null, error: null })
      .mockResolvedValueOnce({ job: running, error: "try later" })
      .mockResolvedValueOnce({ job: running, error: null });
    await expect(host.getLocalJob(job, {})).rejects.toThrow("grant expired");
    await expect(host.getLocalJob(job, {})).rejects.toThrow("Unknown local job: job-1");
    await expect(host.cancelLocalJob(job, {})).rejects.toThrow("Unknown local job: job-1");
    await expect(host.cancelLocalJob(job, {})).rejects.toThrow("cancel denied");
    await expect(host.waitLocalJob(job, {})).rejects.toThrow("Unknown local job: job-1");
    await expect(host.waitLocalJob(job, {})).rejects.toThrow("try later");
    await expect(host.waitLocalJob({ ...job, timeoutMs: 700 }, {})).resolves.toEqual({
      content: [],
      structuredContent: running,
    });
    expect(get.mock.calls).toEqual([[job.jobId], [job.jobId]]);
    expect(cancel.mock.calls).toEqual([[job.jobId], [job.jobId]]);
    expect(wait.mock.calls).toEqual([[job], [job], [{ ...job, timeoutMs: 700 }]]);
  });
});

test("identical connection losses mean definitely unsent before lookup and ambiguous after dispatch; neither is replayed", async () => {
  const wire = link();
  const args = {
    agentId: "agent-full",
    prompt: "change the draft",
    sessionMode: "review",
    activeTurnBehavior: "steer",
  };
  const loss = new DaemonConnectionError("link ended", "DAEMON_CONNECTION_LOST");
  const timeout = new Error("Timeout waiting for message acknowledgment");
  const refused = Object.assign(new Error("recipient archived"), { code: "archived" });
  await resolver(wire.hosts, { callerAgentId: "parent" }).use(remote, async (host, client) => {
    if (!client) throw new Error("Expected routed client");
    const fetch = vi
      .spyOn(client, "fetchAgent")
      .mockRejectedValueOnce(loss)
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ agent: idle, project: null });
    const mode = vi.spyOn(client, "setAgentMode");
    const send = vi
      .spyOn(client, "sendMessage")
      .mockRejectedValueOnce(loss)
      .mockRejectedValueOnce(timeout)
      .mockRejectedValueOnce(refused)
      .mockResolvedValueOnce({ messageId: "receipt-4" });
    await expect(host.sendPrompt(args, {})).rejects.toMatchObject({
      name: "HostOperationRejectedError",
      code: "DAEMON_CONNECTION_LOST",
      cause: loss,
    });
    await expect(host.sendPrompt(args, {})).rejects.toMatchObject({
      name: "HostOperationRejectedError",
      message: "Agent agent-full not found",
    });
    expect(send.mock.calls).toEqual([]);
    await expect(host.sendPrompt(args, {})).rejects.toBe(loss);
    await expect(host.sendPrompt(args, {})).rejects.toBe(timeout);
    await expect(host.sendPrompt(args, {})).rejects.toMatchObject({
      name: "HostOperationRejectedError",
      code: "archived",
      cause: refused,
    });
    await expect(host.sendPrompt(args, {})).resolves.toEqual({
      content: [],
      structuredContent: {
        success: true,
        messageId: "receipt-4",
        status: "idle",
        subscribed: false,
        guidance:
          "Dispatch acknowledged. You are not subscribed to this agent and will not be notified automatically. Call subscribe_agent if you want lifecycle updates.",
      },
    });
    expect(fetch).toHaveBeenCalledTimes(6);
    expect(send.mock.calls).toEqual(
      Array(4).fill([
        idle.id,
        args.prompt,
        {
          sourceAgentId: "parent",
          sourceAgentServerId: local,
          sessionMode: "review",
          activeTurnBehavior: "steer",
        },
      ]),
    );
    expect(mode.mock.calls).toEqual([]);
  });
});

test("a human prompt applies mode on the canonical agent before dispatch and cannot impersonate a subscribed agent", async () => {
  const wire = link();
  const isSubscribed = vi.fn(() => true);
  const context = { remoteCaller: { isSubscribed, canSteer: true } };
  const args = { agentId: "short", prompt: "continue", sessionMode: "review" };
  await resolver(wire.hosts).use(remote, async (host, client) => {
    if (!client) throw new Error("Expected routed client");
    vi.spyOn(client, "fetchAgent").mockResolvedValue({ agent: idle, project: null });
    const mode = vi
      .spyOn(client, "setAgentMode")
      .mockRejectedValueOnce(new Error("invalid mode"))
      .mockResolvedValue(null);
    const send = vi.spyOn(client, "sendMessage").mockResolvedValue({ messageId: "human-1" });
    await expect(host.sendPrompt(args, context)).rejects.toThrow("invalid mode");
    expect(send.mock.calls).toEqual([]);
    await expect(host.sendPrompt(args, context)).resolves.toEqual({
      content: [],
      structuredContent: {
        success: true,
        messageId: "human-1",
        status: "idle",
        subscribed: false,
        guidance:
          "Dispatch acknowledged. Observe completion using get_agent_status/get_agent_activity or SDK/RPC subscriptions and wait APIs.",
      },
    });
    expect(mode.mock.calls).toEqual([
      [idle.id, "review"],
      [idle.id, "review"],
    ]);
    expect(send.mock.calls).toStrictEqual([
      [
        idle.id,
        "continue",
        {
          sessionMode: undefined,
          sourceAgentId: undefined,
          sourceAgentServerId: undefined,
          activeTurnBehavior: undefined,
        },
      ],
    ]);
    expect(isSubscribed.mock.calls).toEqual([]);
  });
});

test("status and activity reject a vanished alias, then project the canonical tail with the resolved mode", async () => {
  const wire = link();
  const alias = { agentId: "short" };
  await resolver(wire.hosts).use(remote, async (host, client) => {
    if (!client) throw new Error("Expected routed client");
    const fetch = vi
      .spyOn(client, "fetchAgent")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ agent: idle, project: null });
    const timeline = vi.spyOn(client, "fetchAgentTimeline").mockResolvedValue({
      requestId: "fetch-tail",
      agentId: idle.id,
      agent: idle,
      direction: "tail",
      projection: "projected",
      epoch: "epoch-1",
      reset: false,
      staleCursor: false,
      gap: false,
      window: { minSeq: 1, maxSeq: 2, nextSeq: 3 },
      startCursor: null,
      endCursor: null,
      hasOlder: false,
      hasNewer: false,
      error: null,
      entries: [
        {
          provider: "codex",
          timestamp,
          seqStart: 1,
          seqEnd: 1,
          sourceSeqRanges: [],
          collapsed: [],
          item: { type: "user_message", text: "  Publish?  " },
        },
        {
          provider: "codex",
          timestamp,
          seqStart: 2,
          seqEnd: 2,
          sourceSeqRanges: [],
          collapsed: [],
          item: { type: "assistant_message", text: "Ready for review" },
        },
      ],
    });
    await expect(host.getActivity(alias, {})).rejects.toThrow("Agent short not found");
    await expect(host.getStatus(alias, {})).rejects.toThrow("Agent short not found");
    expect(timeline.mock.calls).toEqual([]);
    await expect(host.getStatus(alias, {})).resolves.toEqual({
      content: [],
      structuredContent: { status: "idle", snapshot: idle },
    });
    await expect(host.getActivity(alias, {})).resolves.toEqual({
      content: [],
      structuredContent: {
        agentId: idle.id,
        updateCount: 2,
        currentModeId: "auto",
        content: "Showing all 2 activities\n\n[User] Publish?\nReady for review",
      },
    });
    await expect(host.getActivity({ ...alias, limit: 1 }, {})).resolves.toEqual({
      content: [],
      structuredContent: {
        agentId: idle.id,
        updateCount: 2,
        currentModeId: "auto",
        content: "Showing 1 of 2 activities (limited to 1)\n\nReady for review",
      },
    });
    expect(timeline.mock.calls).toEqual([
      [idle.id, { direction: "tail", limit: 0 }],
      [idle.id, { direction: "tail", limit: 1 }],
    ]);
    expect(fetch.mock.calls).toEqual([["short"], ["short"], ["short"], ["short"], ["short"]]);
  });
});

test("label authority is checked before revealing workspace existence and managed workspace options fail before creation", async () => {
  const wire = link();
  const assertMutableLabels = vi.fn(() => {
    throw new Error("reserved parent label");
  });
  const labels = { "paseo.parent-agent-id": "forged" };
  await resolver(wire.hosts, { callerPolicy: { assertMutableLabels } }).use(
    remote,
    async (host, client) => {
      if (!client) throw new Error("Expected routed client");
      const create = vi
        .spyOn(client, "createWorkspace")
        .mockResolvedValueOnce({
          requestId: "rejected",
          workspace: null,
          error: "quota exceeded",
          setupTerminalId: null,
        })
        .mockResolvedValueOnce({
          requestId: "missing",
          workspace: null,
          error: null,
          setupTerminalId: null,
        });
      await expect(
        host.createAgent(
          {
            provider: "codex/reviewer",
            workspaceId: "secret",
            labels,
            initialPrompt: "audit",
            title: "child",
          },
          {},
        ),
      ).rejects.toThrow("reserved parent label");
      expect(assertMutableLabels.mock.calls).toEqual([[labels]]);
      const managed = { isolation: "managed" };
      await expect(host.createWorkspace({ ...managed, path: "/other" }, {})).rejects.toThrow(
        "path cannot be set when isolation is managed",
      );
      await expect(host.createWorkspace({ ...managed, projectId: "project" }, {})).rejects.toThrow(
        "projectId cannot be set when isolation is managed",
      );
      await expect(host.createWorkspace({ ...managed, branch: "main" }, {})).rejects.toThrow(
        "Worktree options require isolation worktree",
      );
      expect(create.mock.calls).toEqual([]);
      await expect(host.createWorkspace(managed, {})).rejects.toThrow("quota exceeded");
      await expect(
        host.createWorkspace({ isolation: "local", projectId: "project", path: "/fixture" }, {}),
      ).rejects.toThrow("Workspace creation failed");
      expect(create.mock.calls).toMatchObject([
        [{ source: { kind: "managed_directory" } }],
        [{ source: { kind: "directory", path: "/fixture", projectId: "project" } }],
      ]);
    },
  );
  expect(wire.requests).toEqual([]);
});

test("metadata refusal prevents a partial rename; a retry that loses the workspace cannot report a successful update", async () => {
  const wire = link();
  const fields = { workspaceId: "  ws-fixture ", metadata: { retired: null }, title: null };
  await resolver(wire.hosts).use(remote, async (host, client) => {
    if (!client) throw new Error("Expected routed client");
    const patch = vi
      .spyOn(client, "setWorkspaceMetadata")
      .mockRejectedValueOnce(new Error("metadata denied"))
      .mockResolvedValueOnce({});
    const title = vi.spyOn(client, "setWorkspaceTitle").mockResolvedValue({ title: null });
    const lookup = vi.spyOn(client, "findWorkspace").mockResolvedValue(null);
    await expect(host.updateWorkspace({ workspaceId: fields.workspaceId }, {})).rejects.toThrow(
      "Specify at least one field to update: title or metadata",
    );
    await expect(host.updateWorkspace(fields, {})).rejects.toThrow("metadata denied");
    expect(title.mock.calls).toEqual([]);
    expect(lookup.mock.calls).toEqual([]);
    await expect(host.updateWorkspace(fields, {})).rejects.toThrow(
      "Workspace ws-fixture not found",
    );
    expect(patch.mock.calls).toEqual([
      ["ws-fixture", { retired: null }],
      ["ws-fixture", { retired: null }],
    ]);
    expect(title.mock.calls).toEqual([["ws-fixture", null]]);
    expect(lookup.mock.calls).toEqual([["ws-fixture"]]);
  });
});

test("discovery normalizes targeted searches and keeps hasMore even when the host supplied no total", async () => {
  const wire = link(
    ({ type, requestId }, reply) => {
      if (type === "fetch_workspace_request")
        reply({
          type: "fetch_workspace_response",
          payload: { requestId, workspace: null, error: null },
        });
      else if (type === "fetch_agents_request")
        reply({
          type: "fetch_agents_response",
          payload: {
            requestId,
            entries: [
              { agent: { ...idle, title: "Review", labels: { topic: "docs" } }, project: null },
            ],
            pageInfo: { ...pageInfo, nextCursor: "after", hasMore: true },
          },
        });
      else if (type === "fetch_workspaces_request")
        reply({
          type: "fetch_workspaces_response",
          payload: {
            requestId,
            entries: [
              {
                id: "ws-fixture",
                projectId: "project",
                projectDisplayName: "Fixtures",
                projectRootPath: "/fixture",
                workspaceDirectory: "/fixture",
                projectKind: "git",
                workspaceKind: "directory",
                name: "Review",
                status: "done",
                activityAt: timestamp,
                gitRuntime: null,
                githubRuntime: null,
                metadata: { note: "private" },
                background: true,
              },
            ],
            pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
          },
        });
      else throw new Error(`Unexpected lookup ${type}`);
    },
    {
      discoveryQuery: true,
      backgroundWorkspaces: true,
      ownedSubscriptions: true,
      workspaceMultiplicity: true,
    },
  );
  await resolver(wire.hosts).use(remote, async (host) => {
    await expect(host.inspectWorkspace({ workspaceId: "  " }, {})).rejects.toThrow(
      "workspaceId is required when targeting a remote host",
    );
    await expect(host.inspectWorkspace({ workspaceId: "  missing  " }, {})).rejects.toThrow(
      "Workspace missing not found",
    );
    await expect(
      host.listAgents(
        {
          query: " Review ",
          workspaceId: " ws-fixture ",
          cwd: " ~/repo ",
          includeBackground: true,
          labels: { topic: "docs" },
          statuses: ["idle"],
          limit: 1,
        },
        {},
      ),
    ).resolves.toEqual({
      content: [],
      structuredContent: {
        agents: [
          {
            agentId: idle.id,
            title: "Review",
            provider: "codex",
            status: "idle",
            cwd: "/fixture",
            workspaceId: "ws-fixture",
            updatedAt: timestamp,
            labels: { topic: "docs" },
          },
        ],
        totalCount: 1,
        hasMore: true,
      },
    });
    await expect(
      host.listWorkspaces(
        { query: "   ", projectId: " project ", cwd: " ~/repo ", includeBackground: true },
        {},
      ),
    ).resolves.toEqual({
      content: [],
      structuredContent: {
        workspaces: [
          {
            workspaceId: "ws-fixture",
            projectId: "project",
            project: "Fixtures",
            name: "Review",
            cwd: "/fixture",
            isolation: "local",
            updatedAt: timestamp,
            background: true,
            hasMetadata: true,
          },
        ],
        totalCount: 1,
        hasMore: false,
      },
    });
  });
  expect(wire.requests).toMatchObject([
    { type: "fetch_workspace_request", workspaceId: "missing" },
    {
      type: "fetch_agents_request",
      filter: {
        query: "Review",
        workspaceId: "ws-fixture",
        cwd: "~/repo",
        labels: { topic: "docs" },
        statuses: ["idle"],
        includeArchived: false,
        includeBackground: true,
      },
      page: { limit: 1 },
      order: "attention",
    },
    {
      type: "fetch_workspaces_request",
      filter: { projectId: "project", cwd: "~/repo", includeBackground: true },
      page: { limit: 20 },
    },
  ]);
  expect(wire.requests[2]?.filter).toEqual({
    projectId: "project",
    cwd: "~/repo",
    includeBackground: true,
  });
});

test("legacy discovery will not resolve relative paths on the origin or repeat a page missing its continuation token", async () => {
  const wire = link(
    ({ type, requestId }, reply) => {
      const payload = { requestId, entries: [], pageInfo: { ...pageInfo, hasMore: true } };
      if (type === "fetch_agents_request") reply({ type: "fetch_agents_response", payload });
      else if (type === "fetch_workspaces_request")
        reply({ type: "fetch_workspaces_response", payload });
      else throw new Error(`Unexpected legacy lookup ${type}`);
    },
    { backgroundWorkspaces: true, workspaceMultiplicity: true },
  );
  await resolver(wire.hosts).use(remote, async (host) => {
    await expect(host.listAgents({ cwd: " ./repo " }, {})).rejects.toThrow(
      "pass an absolute path on the target host",
    );
    await expect(host.listWorkspaces({ cwd: "~/repo" }, {})).rejects.toThrow(
      "pass an absolute path on the target host",
    );
    expect(wire.requests).toEqual([]);
    await expect(
      host.listAgents(
        { cwd: "/fixture", labels: { topic: "docs" }, statuses: ["idle"], includeBackground: true },
        {},
      ),
    ).resolves.toEqual({
      content: [],
      structuredContent: { agents: [], totalCount: 0, hasMore: false },
    });
    await expect(
      host.listWorkspaces({ cwd: "/fixture", projectId: " project ", includeBackground: true }, {}),
    ).resolves.toEqual({
      content: [],
      structuredContent: { workspaces: [], totalCount: 0, hasMore: false },
    });
  });
  expect(wire.requests.map(({ type, filter, page }) => ({ type, filter, page }))).toEqual([
    {
      type: "fetch_agents_request",
      filter: {
        includeArchived: false,
        labels: { topic: "docs" },
        statuses: ["idle"],
        includeBackground: true,
      },
      page: { limit: 200 },
    },
    {
      type: "fetch_workspaces_request",
      filter: { projectId: "project", includeBackground: true },
      page: { limit: 200 },
    },
  ]);
});

function device(registrationId: string, status: HostSummary["status"]): HostSummary {
  return {
    registrationId,
    status,
    serverId: remote,
    label: "Fixture",
    source: { id: `client:${registrationId}`, key: registrationId },
    metadata: {},
    enabled: true,
    targetDescription: "memory",
    lastOnlineAt: null,
    nextRetryAt: null,
    error: null,
    remark: null,
  };
}

test("wait failures consult the selected registration, not a healthy duplicate, and missing agents remain agent outcomes", async () => {
  let error = "remote queue unavailable";
  const wire = link(({ type, requestId }, reply) => {
    if (type !== "wait_for_finish_request") throw new Error(`Unexpected wait: ${type}`);
    reply({
      type: "wait_for_finish_response",
      payload: { requestId, status: "error", final: null, error, lastMessage: null },
    });
  });
  const watcher = observation(wire.hosts);
  const lifetime = new AbortController();
  const wait = () => watcher.use(remote, (host) => host.wait(idle.id, lifetime.signal));
  const other = device("alternate", "online");
  wire.directory.hosts = [other];
  await expect(wait()).rejects.toMatchObject({
    name: "HostObservationError",
    reason: "removed",
    cause: new Error(error),
  });
  wire.directory.hosts = [other, device("selected", "connecting")];
  await expect(wait()).rejects.toMatchObject({
    name: "HostObservationError",
    reason: "connecting",
    cause: new Error(error),
  });
  wire.directory.hosts = [other, device("selected", "offline")];
  await expect(wait()).rejects.toMatchObject({
    name: "HostObservationError",
    reason: "unreachable",
    cause: new Error(error),
  });
  wire.directory.hosts = [other, device("selected", "online")];
  error = `Agent not found: ${idle.id}`;
  await expect(wait()).resolves.toEqual({ status: "error", error, final: null, lastMessage: null });
  expect(wire.listAll).toHaveBeenCalledTimes(3);
  expect(wire.route(3)).toMatchObject({ deviceRegistrationId: "selected", clientName: "guest" });
  expect(wire.closed).toEqual(wire.openRoute.mock.calls.map(([input]) => input.scopeId));
  expect(getEventListeners(lifetime.signal, "abort")).toEqual([]);
});

test("canceling a pending wait disposes its route and the next wait receives only its own result", async () => {
  const pending = gate();
  let hold = true;
  const final = { status: "idle", final: idle, error: null, lastMessage: "finished on retry" };
  const wire = link(({ type, requestId }, reply) => {
    if (type !== "wait_for_finish_request") throw new Error(`Unexpected wait: ${type}`);
    if (hold) {
      pending.resolve();
      return;
    }
    reply({ type: "wait_for_finish_response", payload: { requestId, ...final } });
  });
  wire.directory.hosts = [device("selected", "online")];
  const lifetime = new AbortController();
  const watcher = observation(wire.hosts);
  const canceled = expect(
    watcher.use(remote, (host) => host.wait(idle.id, lifetime.signal)),
  ).rejects.toMatchObject({ name: "HostObservationError", reason: "unreachable" });
  await pending.promise;
  lifetime.abort();
  await canceled;
  expect(wire.closed).toEqual([wire.route().scopeId]);
  expect(wire.route().signal.aborted).toBe(true);
  expect(getEventListeners(lifetime.signal, "abort")).toEqual([]);
  hold = false;
  const retry = new AbortController();
  await expect(watcher.use(remote, (host) => host.wait(idle.id, retry.signal))).resolves.toEqual(
    final,
  );
  expect(wire.closed).toEqual([wire.route().scopeId, wire.route(1).scopeId]);
  expect(getEventListeners(retry.signal, "abort")).toEqual([]);
});

test("idle observations refresh on local wait clearance, retain parent changes in order, and stop receiving removals after both releases", async () => {
  const waiting = { ...idle, waitingOn: 3, localWaitingOn: 1 };
  const settled = { ...idle, waitingOn: 2, localWaitingOn: 0 };
  const moved = { ...settled, labels: { "paseo.parent-agent-id": "new-parent" } };
  let current = idle;
  let message = "initial";
  const wire = link(
    (request, reply) => {
      const { requestId, type } = request;
      switch (type) {
        case "agent.timeline.set_subscription.request":
          reply({
            type: "agent.timeline.set_subscription.response",
            payload: { requestId, subscriptionId: "timeline", agentIds: request.agentIds },
          });
          break;
        case "fetch_agents_request":
          reply({
            type: "fetch_agents_response",
            payload: { requestId, subscriptionId: "roster", entries: [], pageInfo },
          });
          break;
        case "fetch_agent_request":
          reply({
            type: "fetch_agent_response",
            payload: { requestId, agent: current, project: null, error: null },
          });
          break;
        case "wait_for_finish_request":
          reply({
            type: "wait_for_finish_response",
            payload: {
              requestId,
              status: "idle",
              final: current,
              lastMessage: message,
              error: null,
            },
          });
          break;
        case "subscription.release.request":
          reply({
            type: "subscription.release.response",
            payload: { requestId, subscriptionId: request.subscriptionId },
          });
          break;
        default:
          throw new Error(`Unexpected observation request: ${type}`);
      }
    },
    { ownedSubscriptions: true, backgroundWorkspaces: true },
  );
  const lifetime = new AbortController();
  const handler = vi.fn();
  const failed = vi.fn();
  const update = async (payload: object) => {
    await wire.route().frame(
      JSON.stringify({
        type: "session",
        message: { type: "agent_update", payload: { subscriptionId: "roster", ...payload } },
      }),
    );
  };
  await observation(wire.hosts).use(remote, async (host) => {
    const release = await host.observe(idle.id, handler, lifetime.signal, failed);
    try {
      await update({ kind: "upsert", agent: { ...waiting, id: "other" } });
      await update({ kind: "remove", agentId: "other" });
      await update({ kind: "upsert", agent: waiting });
      current = settled;
      message = "review complete";
      await update({ kind: "upsert", agent: settled });
      await setImmediate();
      await update({ kind: "upsert", agent: moved });
      await update({ kind: "remove", agentId: idle.id });
      await setImmediate();
      expect(handler.mock.calls).toEqual([
        [idle, undefined, "initial"],
        [waiting, undefined, null],
        [settled, undefined, "review complete"],
        [moved, undefined, null],
        [null, undefined, null],
      ]);
    } finally {
      await release();
    }
    await update({ kind: "remove", agentId: idle.id });
    await setImmediate();
    expect(handler).toHaveBeenCalledTimes(5);
    expect(failed.mock.calls).toEqual([]);
    expect(
      wire.requests
        .filter((r) => r.type === "wait_for_finish_request")
        .map((r) => [r.agentId, r.timeoutMs]),
    ).toEqual([
      [idle.id, 100],
      [idle.id, 100],
    ]);
    expect(
      wire.requests
        .filter((r) => r.type === "subscription.release.request")
        .map((r) => r.subscriptionId)
        .sort(),
    ).toEqual(["roster", "timeline"]);
  });
  expect(wire.closed).toEqual([wire.route().scopeId]);
  expect(getEventListeners(lifetime.signal, "abort")).toEqual([]);
});
