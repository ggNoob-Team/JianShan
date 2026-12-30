import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import {
  DaemonClientCore,
  type DaemonTransport,
  type DaemonTransportFactory,
} from "./daemon-client-core.js";
type Wire = string | Uint8Array | ArrayBuffer;
interface Attempt {
  sent: Wire[];
  emitOpen(): void;
  emitMessage(data: unknown): void;
}
function fixture(): { factory: DaemonTransportFactory; attempts: Attempt[] } {
  const attempts: Attempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: Wire[] = [];
    const opens = new Set<() => void>();
    const messages = new Set<(data: unknown, binary: boolean) => void>();
    const transport: DaemonTransport = {
      send: (data) => {
        sent.push(data);
      },
      close: () => {},
      onOpen: (h) => {
        opens.add(h);
        return () => opens.delete(h);
      },
      onClose: () => () => {},
      onError: () => () => {},
      onMessage: (h) => {
        messages.add(h);
        return () => messages.delete(h);
      },
    };
    const attempt: Attempt = {
      sent,
      emitOpen: () => {
        for (const h of opens) h();
      },
      emitMessage: (data) => {
        const binary = typeof data !== "string";
        for (const h of messages) h(data, binary);
      },
    };
    attempts.push(attempt);
    return transport;
  };
  return { factory, attempts };
}
function session(message: Record<string, unknown>): string {
  return JSON.stringify({ type: "session", message });
}
function last(attempt: Attempt): Record<string, unknown> {
  const raw = attempt.sent.at(-1);
  if (typeof raw !== "string") throw new Error("Expected text");
  const frame = z.record(z.string(), z.unknown()).parse(JSON.parse(raw));
  if (!frame.message || typeof frame.message !== "object") throw new Error("Expected session");
  return z.record(z.string(), z.unknown()).parse(frame.message);
}
function reply(attempt: Attempt, type: string, id: string, payload: Record<string, unknown>): void {
  attempt.emitMessage(session({ type, payload: { ...payload, requestId: id } }));
}
const clients: DaemonClientCore[] = [];
afterEach(async () => {
  for (const c of clients.splice(0).toReversed()) await c.close();
});
async function connected(
  features: Record<string, boolean> = {},
): Promise<{ client: DaemonClientCore; attempt: Attempt }> {
  const m = fixture();
  const client = new DaemonClientCore({
    url: "ws://wave210.test",
    clientId: "wave210",
    reconnect: { enabled: false },
    transportFactory: m.factory,
    livenessHeartbeat: false,
  });
  clients.push(client);
  const p = client.connect();
  const a = m.attempts[0];
  if (!a) throw new Error("Missing attempt");
  a.emitOpen();
  a.emitMessage(
    session({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "wave210",
        hostname: null,
        version: "0.22.4",
        features,
      },
    }),
  );
  await p;
  return { client, attempt: a };
}

test("returns device activity from the gated RPC", async () => {
  const { client, attempt } = await connected({ deviceActivity: true });
  const p = client.getDeviceActivity({ requestId: "activity-1" });
  const r = last(attempt);
  expect(r).toMatchObject({ type: "daemon.device_activity.get.request", requestId: "activity-1" });
  reply(attempt, "daemon.device_activity.get.response", "activity-1", {
    activeAgentCount: 2,
    activeControlSessionCount: 1,
  });
  await expect(p).resolves.toEqual({ activeAgentCount: 2, activeControlSessionCount: 1 });
});
test("collects diagnostics through the correlated response", async () => {
  const { client, attempt } = await connected();
  const p = client.collectDiagnostics("diagnostics-1");
  const r = last(attempt);
  expect(r).toMatchObject({ type: "diagnostics.request", requestId: "diagnostics-1" });
  reply(attempt, "diagnostics.response", "diagnostics-1", { diagnostic: "ok" });
  await expect(p).resolves.toEqual({ requestId: "diagnostics-1", diagnostic: "ok" });
});
test("lists local speech models and preserves a daemon error", async () => {
  const { client, attempt } = await connected();
  const p = client.listLocalSpeechModels("speech-list");
  const r = last(attempt);
  expect(r).toMatchObject({ type: "speech.local_models.list.request", requestId: "speech-list" });
  reply(attempt, "speech.local_models.list.response", "speech-list", { models: [], error: null });
  await expect(p).resolves.toEqual([]);
  const failed = client.downloadLocalSpeechModel("model-1", "speech-download");
  expect(last(attempt)).toEqual({
    type: "speech.local_models.download.request",
    modelId: "model-1",
    requestId: "speech-download",
  });
  reply(attempt, "speech.local_models.download.response", "speech-download", {
    modelId: "model-1",
    error: "disk full",
  });
  await expect(failed).rejects.toThrow("disk full");
});
test("gets a project icon through the legacy request path", async () => {
  const { client, attempt } = await connected();
  const p = client.requestProjectIcon("/repo", "icon-1");
  const r = last(attempt);
  expect(r).toMatchObject({ type: "project_icon_request", cwd: "/repo", requestId: "icon-1" });
  reply(attempt, "project_icon_response", "icon-1", { cwd: "/repo", icon: null, error: null });
  await expect(p).resolves.toMatchObject({ cwd: "/repo", icon: null, error: null });
});
test("lists provider models and preserves the provider identity", async () => {
  const { client, attempt } = await connected();
  const p = client.listProviderModels("codex", { requestId: "models-1" });
  const r = last(attempt);
  expect(r).toMatchObject({
    type: "list_provider_models_request",
    provider: "codex",
    requestId: "models-1",
  });
  reply(attempt, "list_provider_models_response", "models-1", {
    provider: "codex",
    models: [],
    fetchedAt: "2026-12-30T00:00:00.000Z",
    requestId: "models-1",
  });
  await expect(p).resolves.toMatchObject({ provider: "codex", models: [] });
});
test("rejects a daemon status request before sending when the feature is absent", async () => {
  const { client, attempt } = await connected();
  await expect(client.getDaemonStatus({ requestId: "status-1" })).rejects.toThrow(
    "Update the host to read daemon status.",
  );
  expect(attempt.sent).toHaveLength(1);
});
test("reads project config failure as a structured business error", async () => {
  const { client, attempt } = await connected();
  const p = client.readProjectConfig("/repo", "config-read");
  const r = last(attempt);
  expect(r).toMatchObject({
    type: "read_project_config_request",
    repoRoot: "/repo",
    requestId: "config-read",
  });
  reply(attempt, "read_project_config_response", "config-read", {
    repoRoot: "/repo",
    ok: false,
    error: { code: "not_found", message: "missing config" },
  });
  await expect(p).resolves.toMatchObject({ repoRoot: "/repo", ok: false });
});
test("closing an in-flight diagnostic rejects it and clears the core state", async () => {
  const { client } = await connected();
  const p = client.collectDiagnostics("late-diagnostics");
  const closing = client.close();
  await expect(p).rejects.toThrow("Daemon client closed");
  await closing;
  expect(client.getConnectionState()).toEqual({ status: "disposed" });
});
