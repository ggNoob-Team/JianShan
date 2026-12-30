import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import {
  DaemonClient,
  type DaemonTransport,
  type DaemonTransportFactory,
} from "./daemon-client.js";

type WireData = string | Uint8Array | ArrayBuffer;
interface Attempt {
  sent: WireData[];
  emitOpen(): void;
  emitClose(event?: unknown): void;
  emitMessage(data: unknown): void;
}

function memoryTransport(): { factory: DaemonTransportFactory; attempts: Attempt[] } {
  const attempts: Attempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: WireData[] = [];
    const opens = new Set<() => void>();
    const closes = new Set<(event?: unknown) => void>();
    const messages = new Set<(data: unknown, binary: boolean) => void>();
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
      onError: () => () => {},
      onMessage: (handler) => {
        messages.add(handler);
        return () => messages.delete(handler);
      },
    };
    const attempt: Attempt = {
      sent,
      emitOpen: () => {
        for (const handler of opens) handler();
      },
      emitClose: (event) => {
        for (const handler of closes) handler(event);
      },
      emitMessage: (data) => {
        const binary = typeof data !== "string";
        for (const handler of messages) handler(data, binary);
      },
    };
    attempts.push(attempt);
    return transport;
  };
  return { factory, attempts };
}

function session(payload: Record<string, unknown>): string {
  return JSON.stringify({ type: "session", message: payload });
}

function frame(attempt: Attempt, index = -1): Record<string, unknown> {
  const data = attempt.sent.at(index);
  if (typeof data !== "string") throw new Error("Expected text frame");
  return z.record(z.string(), z.unknown()).parse(JSON.parse(data));
}

function message(attempt: Attempt, index = -1): Record<string, unknown> {
  const parsed = frame(attempt, index).message;
  if (!parsed || typeof parsed !== "object") throw new Error("Expected session message");
  return z.record(z.string(), z.unknown()).parse(parsed);
}

function reply(attempt: Attempt, type: string, id: string, payload: Record<string, unknown>): void {
  attempt.emitMessage(session({ type, payload: { ...payload, requestId: id } }));
}

const clients: DaemonClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
});

async function connect(
  features: Record<string, boolean> = {},
): Promise<{ client: DaemonClient; attempt: Attempt }> {
  const memory = memoryTransport();
  const client = new DaemonClient({
    url: "ws://lane-g70g.test",
    clientId: "lane-g70g-client",
    reconnect: { enabled: false },
    transportFactory: memory.factory,
  });
  clients.push(client);
  const connecting = client.connect();
  const attempt = memory.attempts[0];
  if (!attempt) throw new Error("Transport was not created");
  attempt.emitOpen();
  attempt.emitMessage(
    session({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "server-lane-g70g",
        hostname: null,
        version: "0.14.8",
        features: { ownedSubscriptions: true, ...features },
      },
    }),
  );
  await connecting;
  return { client, attempt };
}

const note = {
  noteId: "note-1",
  projectId: "project-1",
  projectName: "Project One",
  title: "Reminder",
  text: "Keep the change small",
  comment: null,
  source: { workspaceId: null, agentId: null },
  createdAt: "2026-12-28T00:00:00.000Z",
  updatedAt: "2026-12-28T00:00:00.000Z",
};

test("heartbeat, push-token, and ping use text transport accounting", async () => {
  const { client, attempt } = await connect();
  client.sendHeartbeat({
    deviceType: "web",
    focusedAgentId: "agent-1",
    focusedTerminalId: null,
    lastActivityAt: "2026-12-28T00:00:00.000Z",
    appVisible: true,
  });
  expect(message(attempt)).toEqual({
    type: "client_heartbeat",
    deviceType: "web",
    focusedAgentId: "agent-1",
    focusedTerminalId: null,
    lastActivityAt: "2026-12-28T00:00:00.000Z",
    appVisible: true,
  });

  client.registerPushToken("push-token-1");
  expect(message(attempt)).toEqual({ type: "register_push_token", token: "push-token-1" });

  const ping = client.ping({ requestId: "ping-1" });
  const pingFrame = frame(attempt);
  const pingMessage = z.record(z.string(), z.unknown()).parse(pingFrame.message);
  const clientSentAt = z.number().int().parse(pingMessage.clientSentAt);
  expect(pingFrame).toEqual({
    type: "session",
    message: { type: "ping", requestId: "ping-1", clientSentAt },
  });
  attempt.emitMessage(
    session({
      type: "pong",
      payload: {
        requestId: "ping-1",
        clientSentAt: 1,
        serverReceivedAt: 2,
        serverSentAt: 3,
      },
    }),
  );
  await expect(ping).resolves.toMatchObject({
    requestId: "ping-1",
    serverReceivedAt: 2,
    serverSentAt: 3,
  });
});

test("notes and workspace labels correlate mutations and preserve response payloads", async () => {
  const { client, attempt } = await connect();

  const listNotes = client.listNotes({ requestId: "notes-list" });
  expect(message(attempt)).toEqual({ type: "notes.list.request", requestId: "notes-list" });
  reply(attempt, "notes.list.response", "notes-list", { notes: [note] });
  await expect(listNotes).resolves.toEqual([note]);

  const createNote = client.createNote({
    requestId: "notes-create",
    projectId: "project-1",
    title: "Reminder",
    text: "Keep the change small",
    source: { workspaceId: "workspace-1", agentId: null },
  });
  expect(message(attempt)).toMatchObject({
    type: "notes.note.create.request",
    requestId: "notes-create",
    projectId: "project-1",
    title: "Reminder",
  });
  reply(attempt, "notes.note.create.response", "notes-create", {
    note: { ...note, source: { workspaceId: "workspace-1", agentId: null } },
  });
  await expect(createNote).resolves.toMatchObject({ noteId: "note-1", projectId: "project-1" });

  const updateNote = client.updateNote({
    requestId: "notes-update",
    noteId: "note-1",
    projectId: "project-1",
    text: "Keep the change focused",
  });
  expect(message(attempt)).toMatchObject({
    type: "notes.note.update.request",
    text: "Keep the change focused",
  });
  reply(attempt, "notes.note.update.response", "notes-update", { note: null });
  await expect(updateNote).resolves.toBeNull();

  const deleteNote = client.deleteNote({
    requestId: "notes-delete",
    noteId: "note-1",
    projectId: "project-1",
  });
  expect(message(attempt)).toEqual({
    type: "notes.note.delete.request",
    requestId: "notes-delete",
    noteId: "note-1",
    projectId: "project-1",
  });
  reply(attempt, "notes.note.delete.response", "notes-delete", { noteId: "note-1", deleted: true });
  await expect(deleteNote).resolves.toBe(true);

  const label: { name: string; color: "orange" } = { name: "urgent", color: "orange" };
  const labels = client.listWorkspaceLabels({ requestId: "labels-list" });
  expect(message(attempt)).toEqual({
    type: "workspace.label.list.request",
    requestId: "labels-list",
  });
  reply(attempt, "workspace.label.list.response", "labels-list", {
    labels: [label],
    sync: { mode: "snapshot", generation: "generation-1", headSeq: 1, removals: [] },
  });
  await expect(labels).resolves.toMatchObject({ labels: [label] });

  const assigned = client.setWorkspaceLabel({
    requestId: "label-assign",
    workspaceId: "workspace-1",
    label,
    assigned: true,
  });
  expect(message(attempt)).toMatchObject({
    type: "workspace.label.assignment.set.request",
    assigned: true,
  });
  reply(attempt, "workspace.label.assignment.set.response", "label-assign", {
    label,
    workspaceLabels: ["urgent"],
  });
  await expect(assigned).resolves.toEqual({
    requestId: "label-assign",
    label,
    workspaceLabels: ["urgent"],
  });

  const renamed = client.updateWorkspaceLabel({
    requestId: "label-update",
    name: "urgent",
    newName: "important",
    color: "red",
  });
  expect(message(attempt)).toMatchObject({
    type: "workspace.label.update.request",
    name: "urgent",
    newName: "important",
    color: "red",
  });
  reply(attempt, "workspace.label.update.response", "label-update", {
    label: { name: "important", color: "red" },
    affectedWorkspaceCount: 2,
  });
  await expect(renamed).resolves.toEqual({
    requestId: "label-update",
    label: { name: "important", color: "red" },
    affectedWorkspaceCount: 2,
  });

  const inspected = client.inspectWorkspaceLabelDelete({
    requestId: "label-inspect",
    name: "important",
  });
  expect(message(attempt)).toMatchObject({
    type: "workspace.label.delete.inspect.request",
    name: "important",
  });
  reply(attempt, "workspace.label.delete.inspect.response", "label-inspect", {
    affectedWorkspaceCount: 2,
  });
  await expect(inspected).resolves.toEqual({
    requestId: "label-inspect",
    affectedWorkspaceCount: 2,
  });
});

test("workspace recovery rejects business failures, then accepts restore and cleans on disconnect", async () => {
  const { client, attempt } = await connect();
  const inspected = client.inspectWorkspaceRecovery("workspace-1", "recovery-inspect");
  expect(message(attempt)).toEqual({
    type: "workspace.recovery.inspect.request",
    workspaceId: "workspace-1",
    requestId: "recovery-inspect",
  });
  reply(attempt, "workspace.recovery.inspect.response", "recovery-inspect", {
    state: {
      kind: "recoverable",
      workspaceId: "workspace-1",
      workspaceName: "Workspace",
      action: "restore",
      branch: "main",
    },
  });
  await expect(inspected).resolves.toEqual({
    kind: "recoverable",
    workspaceId: "workspace-1",
    workspaceName: "Workspace",
    action: "restore",
    branch: "main",
  });

  const rejected = client.restoreWorkspace("workspace-1", "recovery-reject");
  expect(message(attempt)).toMatchObject({
    type: "workspace.recovery.restore.request",
    workspaceId: "workspace-1",
  });
  reply(attempt, "workspace.recovery.restore.response", "recovery-reject", {
    workspaceId: "workspace-1",
    accepted: false,
    error: "workspace is busy",
  });
  await expect(rejected).rejects.toThrow("workspace is busy");

  const restored = client.restoreWorkspace("workspace-1", "recovery-restore");
  reply(attempt, "workspace.recovery.restore.response", "recovery-restore", {
    workspaceId: "workspace-1",
    accepted: true,
    error: null,
  });
  await restored;

  const pending = client.fetchAgentHistory({ requestId: "history-pending", page: { limit: 10 } });
  expect(message(attempt)).toMatchObject({
    type: "fetch_agent_history_request",
    requestId: "history-pending",
  });
  attempt.emitClose({ code: 1006, reason: "offline" });
  await expect(pending).rejects.toMatchObject({
    code: "DAEMON_CONNECTION_LOST",
    message: "offline",
  });
  expect(client.getConnectionState()).toMatchObject({ status: "disconnected", reason: "offline" });
});
