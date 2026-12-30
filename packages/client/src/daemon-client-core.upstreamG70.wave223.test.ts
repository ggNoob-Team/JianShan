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
function make(): { factory: DaemonTransportFactory; attempts: Attempt[] } {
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
function last(a: Attempt): Record<string, unknown> {
  const raw = a.sent.at(-1);
  if (typeof raw !== "string") throw new Error("Expected text");
  const f = z.record(z.string(), z.unknown()).parse(JSON.parse(raw));
  if (!f.message || typeof f.message !== "object") throw new Error("Expected session");
  return z.record(z.string(), z.unknown()).parse(f.message);
}
function reply(a: Attempt, type: string, id: string, payload: Record<string, unknown>): void {
  a.emitMessage(session({ type, payload: { ...payload, requestId: id } }));
}
const clients: DaemonClientCore[] = [];
afterEach(async () => {
  for (const c of clients.splice(0).toReversed()) await c.close();
});
async function connect(
  features: Record<string, boolean> = {},
): Promise<{ client: DaemonClientCore; attempt: Attempt }> {
  const m = make();
  const c = new DaemonClientCore({
    url: "ws://wave223.test",
    clientId: "wave223",
    reconnect: { enabled: false },
    transportFactory: m.factory,
    livenessHeartbeat: false,
  });
  clients.push(c);
  const p = c.connect();
  const a = m.attempts[0];
  if (!a) throw new Error("Missing attempt");
  a.emitOpen();
  a.emitMessage(
    session({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "wave223",
        hostname: null,
        version: "0.22.4",
        features,
      },
    }),
  );
  await p;
  return { client: c, attempt: a };
}

test("gets daemon config and applies a patch", async () => {
  const { client, attempt } = await connect();
  const get = client.getDaemonConfig("config-get");
  const g = last(attempt);
  reply(attempt, "get_daemon_config_response", "config-get", {
    config: { mcp: { injectIntoAgents: true } },
  });
  await expect(get).resolves.toMatchObject({ requestId: "config-get" });
  const patch = client.patchDaemonConfig({ mcp: { injectIntoAgents: false } }, "config-patch");
  const p = last(attempt);
  expect(p).toMatchObject({ type: "set_daemon_config_request", requestId: "config-patch" });
  reply(attempt, "set_daemon_config_response", "config-patch", {
    config: { mcp: { injectIntoAgents: false } },
  });
  await expect(patch).resolves.toMatchObject({ requestId: "config-patch" });
  void g;
});
test("returns provider diagnostic text", async () => {
  const { client, attempt } = await connect();
  const p = client.getProviderDiagnostic("codex", { requestId: "diag-provider" });
  const r = last(attempt);
  expect(r).toMatchObject({ type: "provider_diagnostic_request", provider: "codex" });
  reply(attempt, "provider_diagnostic_response", "diag-provider", {
    provider: "codex",
    diagnostic: "ready",
  });
  await expect(p).resolves.toEqual({
    provider: "codex",
    diagnostic: "ready",
    requestId: "diag-provider",
  });
});
test("refreshes providers snapshot with known hashes", async () => {
  const { client, attempt } = await connect();
  const p = client.getProvidersSnapshot({
    cwd: "/repo",
    ifNoneMatch: "etag-1",
    knownHashes: ["hash-1"],
    requestId: "snap-1",
  });
  const r = last(attempt);
  expect(r).toMatchObject({
    type: "get_providers_snapshot_request",
    cwd: "/repo",
    ifNoneMatch: "etag-1",
    knownHashes: ["hash-1"],
  });
  reply(attempt, "get_providers_snapshot_response", "snap-1", {
    cwd: "/repo",
    entries: [],
    fetchedAt: {},
    generatedAt: "2026-12-30T00:00:00.000Z",
    requestId: "snap-1",
  });
  await expect(p).resolves.toMatchObject({ entries: [] });
});
test("downloads and deletes local speech models with request correlation", async () => {
  const { client, attempt } = await connect();
  const download = client.downloadLocalSpeechModel("model-1", "speech-d");
  expect(last(attempt)).toMatchObject({
    type: "speech.local_models.download.request",
    modelId: "model-1",
  });
  reply(attempt, "speech.local_models.download.response", "speech-d", {
    modelId: "model-1",
    error: null,
  });
  await download;
  const deleted = client.deleteLocalSpeechModel("model-1", "speech-x");
  expect(last(attempt)).toMatchObject({
    type: "speech.local_models.delete.request",
    modelId: "model-1",
  });
  reply(attempt, "speech.local_models.delete.response", "speech-x", {
    modelId: "model-1",
    error: null,
  });
  await deleted;
});
test("writes project config and preserves revision payload", async () => {
  const { client, attempt } = await connect();
  const p = client.writeProjectConfig({
    repoRoot: "/repo",
    config: {},
    expectedRevision: null,
    requestId: "write-config",
  });
  const r = last(attempt);
  expect(r).toMatchObject({
    type: "write_project_config_request",
    repoRoot: "/repo",
    requestId: "write-config",
  });
  reply(attempt, "write_project_config_response", "write-config", {
    repoRoot: "/repo",
    ok: true,
    config: {},
    revision: "rev-1",
  });
  await expect(p).resolves.toMatchObject({ ok: true, revision: "rev-1" });
});
test("reloads daemon config only when the feature is advertised", async () => {
  const { client, attempt } = await connect({ daemonConfigReload: true });
  const p = client.reloadDaemonConfig("reload-1");
  expect(last(attempt)).toMatchObject({
    type: "daemon.config.reload.request",
    requestId: "reload-1",
  });
  reply(attempt, "daemon.config.reload.response", "reload-1", {
    appliedPaths: ["mcp.enabled"],
    restartRequiredPaths: [],
    overrideControlledPaths: [],
  });
  await expect(p).resolves.toMatchObject({ appliedPaths: ["mcp.enabled"] });
});
test("provider model request preserves a non-empty multi-provider response", async () => {
  const { client, attempt } = await connect();
  const pending = client.listProviderModels("codex", { requestId: "models" });
  expect(last(attempt)).toMatchObject({ type: "list_provider_models_request", provider: "codex" });
  reply(attempt, "list_provider_models_response", "models", {
    provider: "codex",
    models: [
      { provider: "codex", id: "gpt-5", isSelectable: true },
      { provider: "codex", id: "gpt-5-mini", isSelectable: true },
    ],
    fetchedAt: "2026-12-30T00:00:00.000Z",
    requestId: "models",
  });
  await expect(pending).resolves.toMatchObject({
    provider: "codex",
    models: [{ id: "gpt-5" }, { id: "gpt-5-mini" }],
  });
});
test("daemon pairing offer correlates the request and preserves role metadata", async () => {
  const { client, attempt } = await connect();
  const pending = client.getDaemonPairingOffer({
    requestId: "pairing-1",
    clientName: "Wave 223",
    role: "member",
  });
  expect(last(attempt)).toMatchObject({
    type: "daemon.get_pairing_offer.request",
    clientName: "Wave 223",
    role: "member",
    requestId: "pairing-1",
  });
  reply(attempt, "daemon.get_pairing_offer.response", "pairing-1", {
    url: "paseo://pairing",
    qr: null,
    relayEnabled: false,
    clientName: "Wave 223",
    role: "member",
  });
  await expect(pending).resolves.toMatchObject({
    requestId: "pairing-1",
    url: "paseo://pairing",
    role: "member",
  });
});
