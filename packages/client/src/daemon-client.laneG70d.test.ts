import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import {
  DaemonClient,
  type DaemonTransport,
  type DaemonTransportFactory,
} from "./daemon-client.js";

type WireData = string | Uint8Array | ArrayBuffer;

interface MemoryAttempt {
  sent: WireData[];
  emitOpen(): void;
  emitClose(event?: unknown): void;
  emitError(event?: unknown): void;
  emitMessage(data: unknown): void;
}

function createMemoryTransportFactory(): {
  factory: DaemonTransportFactory;
  attempts: MemoryAttempt[];
} {
  const attempts: MemoryAttempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: WireData[] = [];
    const opens = new Set<() => void>();
    const closes = new Set<(event?: unknown) => void>();
    const errors = new Set<(event?: unknown) => void>();
    const messages = new Set<(data: unknown, isBinary: boolean) => void>();
    const transport: DaemonTransport = {
      send: (data) => {
        sent.push(data);
      },
      close: () => {},
      onOpen: (handler) => {
        opens.add(handler);
        return () => opens.delete(handler);
      },
      onClose: (handler) => {
        closes.add(handler);
        return () => closes.delete(handler);
      },
      onError: (handler) => {
        errors.add(handler);
        return () => errors.delete(handler);
      },
      onMessage: (handler) => {
        messages.add(handler);
        return () => messages.delete(handler);
      },
    };
    const attempt: MemoryAttempt = {
      sent,
      emitOpen: () => {
        for (const handler of opens) handler();
      },
      emitClose: (event) => {
        for (const handler of closes) handler(event);
      },
      emitError: (event) => {
        for (const handler of errors) handler(event);
      },
      emitMessage: (data) => {
        const isBinary = typeof data !== "string";
        for (const handler of messages) handler(data, isBinary);
      },
    };
    attempts.push(attempt);
    return transport;
  };
  return { factory, attempts };
}

function sessionMessage(message: Record<string, unknown>): string {
  return JSON.stringify({ type: "session", message });
}

function serverInfoMessage(serverId: string): string {
  return sessionMessage({
    type: "status",
    payload: {
      status: "server_info",
      serverId,
      hostname: null,
      version: "0.14.8",
      features: { ownedSubscriptions: true, agentMessageProvenance: true },
    },
  });
}

function outboundFrames(attempt: MemoryAttempt): Array<Record<string, unknown>> {
  return attempt.sent
    .filter((data): data is string => typeof data === "string")
    .map((data) => z.record(z.string(), z.unknown()).parse(JSON.parse(data)));
}

function outboundMessage(attempt: MemoryAttempt, type: string): Record<string, unknown> {
  const frame = outboundFrames(attempt)
    .toReversed()
    .find((entry) => {
      if (entry.type !== "session" || typeof entry.message !== "object" || entry.message === null) {
        return false;
      }
      return "type" in entry.message && entry.message.type === type;
    });
  if (!frame || typeof frame.message !== "object" || frame.message === null) {
    throw new Error(`Missing outbound session message ${type}`);
  }
  return z.record(z.string(), z.unknown()).parse(frame.message);
}

function requestId(message: Record<string, unknown>): string {
  return z.string().min(1).parse(message.requestId);
}

function respond(
  attempt: MemoryAttempt,
  responseType: string,
  responseRequestId: string,
  payload: Record<string, unknown>,
): void {
  attempt.emitMessage(
    sessionMessage({
      type: responseType,
      payload: { ...payload, requestId: responseRequestId },
    }),
  );
}

async function connectedClient(): Promise<{
  client: DaemonClient;
  attempt: MemoryAttempt;
}> {
  const memory = createMemoryTransportFactory();
  const client = new DaemonClient({
    url: "ws://lane-g70d.test/ws",
    clientId: "lane-g70d-client",
    reconnect: { enabled: false },
    transportFactory: memory.factory,
  });
  clients.push(client);
  const connecting = client.connect();
  const attempt = memory.attempts[0];
  if (!attempt) throw new Error("transport was not created");
  attempt.emitOpen();
  attempt.emitMessage(serverInfoMessage("server-lane-g70d"));
  await connecting;
  return { client, attempt };
}

const clients: DaemonClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
});

test("agent controls correlate requests, return notices, and expose rejected actions", async () => {
  const { client, attempt } = await connectedClient();

  const sendPromise = client.sendAgentMessage("agent-1", "continue", {
    messageId: "message-1",
    activeTurnBehavior: "interrupt",
  });
  const sendRequest = outboundMessage(attempt, "send_agent_message_request");
  const sendRequestId = requestId(sendRequest);
  expect(sendRequest).toEqual({
    type: "send_agent_message_request",
    agentId: "agent-1",
    text: "continue",
    messageId: "message-1",
    activeTurnBehavior: "interrupt",
    requestId: sendRequestId,
  });
  respond(attempt, "send_agent_message_response", sendRequestId, {
    agentId: "agent-1",
    accepted: true,
    deliveryStatus: "queued",
    error: null,
  });
  await expect(sendPromise).resolves.toEqual({ deliveryStatus: "queued" });

  const modePromise = client.setAgentMode("agent-1", "plan");
  const modeRequest = outboundMessage(attempt, "set_agent_mode_request");
  expect(modeRequest).toMatchObject({ agentId: "agent-1", modeId: "plan" });
  const modeRequestId = requestId(modeRequest);
  respond(attempt, "set_agent_mode_response", modeRequestId, {
    agentId: "agent-1",
    accepted: true,
    error: null,
    notice: { type: "info", message: "mode applied" },
  });
  await expect(modePromise).resolves.toEqual({ type: "info", message: "mode applied" });

  const modelPromise = client.setAgentModel("agent-1", "model-x");
  const modelRequest = outboundMessage(attempt, "set_agent_model_request");
  expect(modelRequest).toMatchObject({ agentId: "agent-1", modelId: "model-x" });
  const modelRequestId = requestId(modelRequest);
  respond(attempt, "set_agent_model_response", modelRequestId, {
    agentId: "agent-1",
    accepted: true,
    error: null,
  });
  await modelPromise;

  const featurePromise = client.setAgentFeature("agent-1", "streaming", true);
  const featureRequest = outboundMessage(attempt, "set_agent_feature_request");
  expect(featureRequest).toMatchObject({ agentId: "agent-1", featureId: "streaming", value: true });
  const featureRequestId = requestId(featureRequest);
  respond(attempt, "set_agent_feature_response", featureRequestId, {
    agentId: "agent-1",
    accepted: true,
    error: null,
  });
  await featurePromise;

  const thinkingPromise = client.setAgentThinkingOption("agent-1", "balanced");
  const thinkingRequest = outboundMessage(attempt, "set_agent_thinking_request");
  expect(thinkingRequest).toMatchObject({ agentId: "agent-1", thinkingOptionId: "balanced" });
  const thinkingRequestId = requestId(thinkingRequest);
  respond(attempt, "set_agent_thinking_response", thinkingRequestId, {
    agentId: "agent-1",
    accepted: true,
    error: null,
    notice: null,
  });
  await expect(thinkingPromise).resolves.toBeNull();

  const cancelPromise = client.cancelAgent("agent-1");
  const cancelRequest = outboundMessage(attempt, "cancel_agent_request");
  const cancelRequestId = requestId(cancelRequest);
  respond(attempt, "cancel_agent_response", cancelRequestId, {
    agentId: "agent-1",
    agent: null,
    error: null,
  });
  await cancelPromise;

  const updatePromise = client.updateAgent("agent-1", {
    name: "Renamed",
    labels: { lane: "g70d" },
    createdBy: { clientId: "creator", clientName: "Test client" },
  });
  const updateRequest = outboundMessage(attempt, "update_agent_request");
  expect(updateRequest).toMatchObject({
    agentId: "agent-1",
    name: "Renamed",
    labels: { lane: "g70d" },
    createdBy: { clientId: "creator", clientName: "Test client" },
  });
  const updateRequestId = requestId(updateRequest);
  respond(attempt, "update_agent_response", updateRequestId, {
    agentId: "agent-1",
    accepted: true,
    error: null,
  });
  await updatePromise;

  const archivePromise = client.archiveAgent("agent-1");
  const archiveRequest = outboundMessage(attempt, "archive_agent_request");
  const archiveRequestId = requestId(archiveRequest);
  respond(attempt, "agent_archived", archiveRequestId, {
    agentId: "agent-1",
    archivedAt: "2026-12-28T00:00:00.000Z",
  });
  await expect(archivePromise).resolves.toEqual({ archivedAt: "2026-12-28T00:00:00.000Z" });

  const deletePromise = client.deleteAgent("agent-1");
  const deleteRequest = outboundMessage(attempt, "delete_agent_request");
  const deleteRequestId = requestId(deleteRequest);
  respond(attempt, "agent_deleted", deleteRequestId, { agentId: "agent-1" });
  await deletePromise;

  const rejected = client.setAgentMode("agent-1", "invalid");
  const rejectedRequest = outboundMessage(attempt, "set_agent_mode_request");
  const rejectedRequestId = requestId(rejectedRequest);
  respond(attempt, "set_agent_mode_response", rejectedRequestId, {
    agentId: "agent-1",
    accepted: false,
    error: "mode unavailable",
  });
  await expect(rejected).rejects.toThrow("mode unavailable");
});

test("attention and permission controls send their exact one-way session messages", async () => {
  const { client, attempt } = await connectedClient();

  const clearAgent = client.clearAgentAttention(["agent-1", "agent-2"]);
  const clearAgentRequest = outboundMessage(attempt, "clear_agent_attention");
  expect(clearAgentRequest).toMatchObject({ agentId: ["agent-1", "agent-2"] });
  const clearAgentRequestId = requestId(clearAgentRequest);
  respond(attempt, "clear_agent_attention_response", clearAgentRequestId, {
    agentId: ["agent-1", "agent-2"],
    agents: [],
  });
  await clearAgent;

  const clearWorkspace = client.clearWorkspaceAttention("workspace-1");
  const clearWorkspaceRequest = outboundMessage(attempt, "workspace.clear_attention.request");
  expect(clearWorkspaceRequest).toMatchObject({ workspaceId: "workspace-1" });
  const clearWorkspaceRequestId = requestId(clearWorkspaceRequest);
  respond(attempt, "workspace.clear_attention.response", clearWorkspaceRequestId, {
    workspaceId: "workspace-1",
    clearedAgentIds: ["agent-1"],
    results: [
      { workspaceId: "workspace-1", clearedAgentIds: ["agent-1"], success: true, error: null },
    ],
    success: true,
    error: null,
  });
  await clearWorkspace;

  await client.respondToPermission("agent-1", "permission-1", {
    behavior: "deny",
    selectedActionId: "deny-once",
    message: "not now",
    interrupt: true,
  });
  const permissionRequest = outboundMessage(attempt, "agent_permission_response");
  expect(permissionRequest).toEqual({
    type: "agent_permission_response",
    agentId: "agent-1",
    requestId: "permission-1",
    response: {
      behavior: "deny",
      selectedActionId: "deny-once",
      message: "not now",
      interrupt: true,
    },
  });
});

test("terminal controls preserve request fields and resolve terminal lifecycle responses", async () => {
  const { client, attempt } = await connectedClient();
  const terminal = {
    id: "terminal-1",
    name: "shell",
    cwd: "/repo",
    workspaceId: "workspace-1",
  };

  const listPromise = client.listTerminals("/repo", "term-list");
  expect(outboundMessage(attempt, "list_terminals_request")).toEqual({
    type: "list_terminals_request",
    cwd: "/repo",
    requestId: "term-list",
  });
  respond(attempt, "list_terminals_response", "term-list", { cwd: "/repo", terminals: [terminal] });
  await expect(listPromise).resolves.toEqual({
    cwd: "/repo",
    terminals: [terminal],
    requestId: "term-list",
  });

  const createPromise = client.createTerminal("/repo", "shell", "term-create", {
    workspaceId: "workspace-1",
    command: "bash",
    args: ["-lc", "pwd"],
    size: { rows: 24, cols: 80 },
  });
  const createRequest = outboundMessage(attempt, "create_terminal_request");
  expect(createRequest).toMatchObject({
    cwd: "/repo",
    name: "shell",
    workspaceId: "workspace-1",
    command: "bash",
    args: ["-lc", "pwd"],
    size: { rows: 24, cols: 80 },
    requestId: "term-create",
  });
  respond(attempt, "create_terminal_response", "term-create", { terminal, error: null });
  await expect(createPromise).resolves.toEqual({ terminal, error: null, requestId: "term-create" });

  client.sendTerminalInput("terminal-1", { type: "input", data: "ls\n" });
  expect(outboundMessage(attempt, "terminal_input")).toEqual({
    type: "terminal_input",
    terminalId: "terminal-1",
    message: { type: "input", data: "ls\n" },
  });

  const renamePromise = client.renameTerminal({
    terminalId: "terminal-1",
    title: "new title",
    requestId: "term-rename",
  });
  const renameRequest = outboundMessage(attempt, "terminal.rename.request");
  expect(renameRequest).toEqual({
    type: "terminal.rename.request",
    terminalId: "terminal-1",
    title: "new title",
    requestId: "term-rename",
  });
  respond(attempt, "terminal.rename.response", "term-rename", { success: true, error: null });
  await expect(renamePromise).resolves.toEqual({
    requestId: "term-rename",
    success: true,
    error: null,
  });

  const capturePromise = client.captureTerminal(
    "terminal-1",
    { start: 2, end: 4, stripAnsi: true },
    "term-capture",
  );
  const captureRequest = outboundMessage(attempt, "capture_terminal_request");
  expect(captureRequest).toEqual({
    type: "capture_terminal_request",
    terminalId: "terminal-1",
    start: 2,
    end: 4,
    stripAnsi: true,
    requestId: "term-capture",
  });
  respond(attempt, "capture_terminal_response", "term-capture", {
    terminalId: "terminal-1",
    lines: ["a", "b"],
    totalLines: 2,
  });
  await expect(capturePromise).resolves.toEqual({
    terminalId: "terminal-1",
    lines: ["a", "b"],
    totalLines: 2,
    requestId: "term-capture",
  });

  const killPromise = client.killTerminal("terminal-1", "term-kill");
  expect(outboundMessage(attempt, "kill_terminal_request")).toEqual({
    type: "kill_terminal_request",
    terminalId: "terminal-1",
    requestId: "term-kill",
  });
  respond(attempt, "kill_terminal_response", "term-kill", {
    terminalId: "terminal-1",
    success: true,
  });
  await expect(killPromise).resolves.toEqual({
    terminalId: "terminal-1",
    success: true,
    requestId: "term-kill",
  });
});

test("workspace script and archive RPCs preserve workspace identity and errors", async () => {
  const { client, attempt } = await connectedClient();

  const listPromise = client.listWorkspaceScripts("workspace-1", "scripts-list");
  expect(outboundMessage(attempt, "workspace.script.list.request")).toEqual({
    type: "workspace.script.list.request",
    workspaceId: "workspace-1",
    requestId: "scripts-list",
  });
  respond(attempt, "workspace.script.list.response", "scripts-list", {
    workspaceId: "workspace-1",
    scripts: [],
    error: null,
  });
  await expect(listPromise).resolves.toEqual({
    workspaceId: "workspace-1",
    scripts: [],
    error: null,
    requestId: "scripts-list",
  });

  const startPromise = client.startWorkspaceScript("workspace-1", "dev", "script-start");
  expect(outboundMessage(attempt, "start_workspace_script_request")).toEqual({
    type: "start_workspace_script_request",
    workspaceId: "workspace-1",
    scriptName: "dev",
    requestId: "script-start",
  });
  respond(attempt, "start_workspace_script_response", "script-start", {
    workspaceId: "workspace-1",
    scriptName: "dev",
    terminalId: "terminal-2",
    error: null,
  });
  await expect(startPromise).resolves.toEqual({
    workspaceId: "workspace-1",
    scriptName: "dev",
    terminalId: "terminal-2",
    error: null,
    requestId: "script-start",
  });

  const statusPromise = client.startWorkspaceScriptWithStatus(
    "workspace-1",
    "dev",
    "script-status",
  );
  expect(outboundMessage(attempt, "workspace.script.start.request")).toEqual({
    type: "workspace.script.start.request",
    workspaceId: "workspace-1",
    scriptName: "dev",
    requestId: "script-status",
  });
  respond(attempt, "workspace.script.start.response", "script-status", {
    workspaceId: "workspace-1",
    scriptName: "dev",
    script: null,
    error: null,
  });
  await expect(statusPromise).resolves.toEqual({
    workspaceId: "workspace-1",
    scriptName: "dev",
    script: null,
    error: null,
    requestId: "script-status",
  });

  const stopPromise = client.stopWorkspaceScript("workspace-1", "dev", "script-stop");
  expect(outboundMessage(attempt, "workspace.script.stop.request")).toEqual({
    type: "workspace.script.stop.request",
    workspaceId: "workspace-1",
    scriptName: "dev",
    requestId: "script-stop",
  });
  respond(attempt, "workspace.script.stop.response", "script-stop", {
    workspaceId: "workspace-1",
    scriptName: "dev",
    script: null,
    error: null,
  });
  await expect(stopPromise).resolves.toEqual({
    workspaceId: "workspace-1",
    scriptName: "dev",
    script: null,
    error: null,
    requestId: "script-stop",
  });

  const archivePromise = client.archiveWorkspace("workspace-1", "workspace-archive");
  expect(outboundMessage(attempt, "archive_workspace_request")).toEqual({
    type: "archive_workspace_request",
    workspaceId: "workspace-1",
    requestId: "workspace-archive",
  });
  respond(attempt, "archive_workspace_response", "workspace-archive", {
    workspaceId: "workspace-1",
    archivedAt: "2026-12-28T00:00:00.000Z",
    error: null,
  });
  await expect(archivePromise).resolves.toEqual({
    workspaceId: "workspace-1",
    archivedAt: "2026-12-28T00:00:00.000Z",
    error: null,
    requestId: "workspace-archive",
  });
});

test("checkout RPC families correlate git operations and schedule lifecycle responses", async () => {
  const { client, attempt } = await connectedClient();

  const commitPromise = client.checkoutCommit(
    "/repo",
    { message: "save", addAll: true },
    "git-commit",
  );
  expect(outboundMessage(attempt, "checkout_commit_request")).toEqual({
    type: "checkout_commit_request",
    cwd: "/repo",
    message: "save",
    addAll: true,
    requestId: "git-commit",
  });
  respond(attempt, "checkout_commit_response", "git-commit", {
    cwd: "/repo",
    success: true,
    error: null,
  });
  await expect(commitPromise).resolves.toEqual({
    cwd: "/repo",
    success: true,
    error: null,
    requestId: "git-commit",
  });

  const pullPromise = client.checkoutPull("/repo", "git-pull");
  respond(attempt, "checkout_pull_response", "git-pull", {
    cwd: "/repo",
    success: true,
    error: null,
  });
  await expect(pullPromise).resolves.toEqual({
    cwd: "/repo",
    success: true,
    error: null,
    requestId: "git-pull",
  });

  const switchPromise = client.checkoutSwitchBranch("/repo", "feature/test", "git-switch");
  expect(outboundMessage(attempt, "checkout_switch_branch_request")).toEqual({
    type: "checkout_switch_branch_request",
    cwd: "/repo",
    branch: "feature/test",
    requestId: "git-switch",
  });
  respond(attempt, "checkout_switch_branch_response", "git-switch", {
    cwd: "/repo",
    success: true,
    branch: "feature/test",
    source: "local",
    error: null,
  });
  await expect(switchPromise).resolves.toEqual({
    cwd: "/repo",
    success: true,
    branch: "feature/test",
    source: "local",
    error: null,
    requestId: "git-switch",
  });

  const commitsPromise = client.listCheckoutCommits("/repo", "git-commits");
  respond(attempt, "checkout.commits.list.response", "git-commits", {
    cwd: "/repo",
    baseRef: "main",
    commits: [],
    error: null,
  });
  await expect(commitsPromise).resolves.toEqual({ baseRef: "main", commits: [] });

  const diffPromise = client.getCommitFileDiff("/repo", "abc123", "src/index.ts", "git-diff");
  expect(outboundMessage(attempt, "checkout.commits.file_diff.request")).toEqual({
    type: "checkout.commits.file_diff.request",
    cwd: "/repo",
    sha: "abc123",
    path: "src/index.ts",
    requestId: "git-diff",
  });
  respond(attempt, "checkout.commits.file_diff.response", "git-diff", {
    cwd: "/repo",
    sha: "abc123",
    path: "src/index.ts",
    file: null,
    error: null,
  });
  await expect(diffPromise).resolves.toEqual({ file: null });

  const listSchedule = client.scheduleList("schedule-list");
  expect(outboundMessage(attempt, "schedule/list")).toEqual({
    type: "schedule/list",
    requestId: "schedule-list",
  });
  respond(attempt, "schedule/list/response", "schedule-list", { schedules: [], error: null });
  await expect(listSchedule).resolves.toEqual({
    requestId: "schedule-list",
    schedules: [],
    error: null,
  });

  const deleteSchedule = client.scheduleDelete({ id: "schedule-1", requestId: "schedule-delete" });
  expect(outboundMessage(attempt, "schedule/delete")).toEqual({
    type: "schedule/delete",
    scheduleId: "schedule-1",
    requestId: "schedule-delete",
  });
  respond(attempt, "schedule/delete/response", "schedule-delete", {
    scheduleId: "schedule-1",
    error: null,
  });
  await expect(deleteSchedule).resolves.toEqual({
    requestId: "schedule-delete",
    scheduleId: "schedule-1",
    error: null,
  });
});
