import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { Server } from "node:net";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTempDir } from "../test-utils/temp-dir.js";
import { createTestLogger } from "../test-utils/test-logger.js";
import { createTerminalManager } from "../terminal/terminal-manager.js";
import type { PaseoToolCatalog } from "./agent/tools/types.js";
import type { startWorkerTerminalManager } from "../terminal/worker-terminal-manager.js";
import type { acquireDaemonProcessLauncher } from "../utils/spawn.js";
import { AgentManagerShuttingDownError } from "./agent/agent-manager.js";
import type { AgentProviderRuntime, createAgentProviderRuntime } from "./agent/provider-runtime.js";
import { type AgentTimeline, TimelineClosedError } from "./agent/timeline/index.js";
import {
  createPaseoDaemon,
  type PaseoDaemonConfig,
  type PaseoDaemonDependencies,
} from "./bootstrap.js";
import { type DaemonDatabase, DatabaseClosedError } from "./database/index.js";
import type { ManagedProcessRegistry } from "./managed-processes/managed-processes.js";
import type { OrchestrationSkills } from "./orchestration-skills/index.js";
import { BuiltinPluginLoader } from "./plugins/builtin/index.js";
import { createSpeechService } from "./speech/speech-runtime.js";

// Only the provider interface consumed before listening is available. There is no bridge,
// catalog discovery, provider binary, terminal worker, launcher or live HTTP endpoint.
type OfflineProviders = Pick<AgentProviderRuntime, "shutdown" | "setPaseoToolCatalogFactory"> & {
  snapshotManager: Pick<
    AgentProviderRuntime["snapshotManager"],
    "getAgentManagerProviderState" | "replacePluginProviders"
  >;
};
const boundary = vi.hoisted(() => ({
  acquire: vi.fn<typeof acquireDaemonProcessLauncher>(),
  release: vi.fn<() => Promise<void>>(),
  worker: vi.fn<typeof startWorkerTerminalManager>(),
  providers:
    vi.fn<(...args: Parameters<typeof createAgentProviderRuntime>) => Promise<OfflineProviders>>(),
  shutdown: vi.fn<AgentProviderRuntime["shutdown"]>(),
  catalog: vi.fn<AgentProviderRuntime["setPaseoToolCatalogFactory"]>(),
  skills: vi.fn<OrchestrationSkills["autoUpdate"]>(),
  databases: new Array<DaemonDatabase>(),
  timelines: new Array<AgentTimeline>(),
  forbidden: vi.fn((): never => {
    throw new Error("Unexpected external I/O during offline assembly");
  }),
}));

vi.mock(import("../utils/spawn.js"), async (original) => ({
  ...(await original()),
  acquireDaemonProcessLauncher: boundary.acquire,
  spawnProcess: boundary.forbidden,
  execCommand: boundary.forbidden,
}));
vi.mock(import("../utils/run-git-command.js"), async (original) => ({
  ...(await original()),
  configureGitProcessPolicy: vi.fn(),
}));
vi.mock("./host-name.js", () => ({ getHostName: () => "offline-machine" }));
vi.mock("./host-machine-kind.js", () => ({
  primeHostMachineKind: async () => "container",
  getCachedHostMachineKind: () => "container",
}));
vi.mock("../terminal/worker-terminal-manager.js", () => ({
  startWorkerTerminalManager: boundary.worker,
}));
vi.mock("./agent/provider-runtime.js", () => ({ createAgentProviderRuntime: boundary.providers }));
vi.mock("./orchestration-skills/index.js", () => ({
  createOrchestrationSkills: () => ({ autoUpdate: boundary.skills }),
}));
vi.mock(import("./daemon-keypair.js"), async (original) => ({
  ...(await original()),
  loadOrCreateDaemonKeyPair: async () => ({
    publicKeyB64: "offline-fixture",
    keyPair: { publicKey: new Uint8Array(32), secretKey: new Uint8Array(32) },
  }),
}));
// Run the real migrations without a file-backed WAL maintenance worker.
vi.mock(import("./database/index.js"), async (original) => {
  const database = await original();
  return {
    ...database,
    openDaemonDatabase(input) {
      const handle = database.openDaemonDatabase({ ...input, path: ":memory:" });
      boundary.databases.push(handle);
      return handle;
    },
  };
});
vi.mock(import("./agent/timeline/index.js"), async (original) => {
  const timeline = await original();
  return {
    ...timeline,
    createStoredAgentTimeline(database) {
      const handle = timeline.createStoredAgentTimeline(database);
      boundary.timelines.push(handle);
      return handle;
    },
  };
});

const logger = createTestLogger();
const scope = { agentId: "11111111-2222-4333-8444-555555555555" };

beforeEach(() => {
  vi.spyOn(Server.prototype, "listen").mockImplementation(boundary.forbidden);

  vi.stubEnv("PASEO_SERVER_ID", "");
  vi.stubEnv("NoDefaultCurrentDirectoryInExePath", "1");
  boundary.release.mockResolvedValue(undefined);
  boundary.acquire.mockResolvedValue(boundary.release);
  boundary.skills.mockResolvedValue({
    state: "not-installed",
    available: [],
    installed: [],
    ops: [],
    selection: { mode: "all" },
  });
  boundary.shutdown.mockResolvedValue(undefined);
  boundary.providers.mockImplementation(async () => ({
    snapshotManager: {
      getAgentManagerProviderState: () => ({ clients: {}, providerDefinitions: {} }),
      replacePluginProviders: () => ({ clients: {}, providerDefinitions: {} }),
    },
    setPaseoToolCatalogFactory: boundary.catalog,
    shutdown: boundary.shutdown,
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  boundary.databases.length = 0;
  boundary.timelines.length = 0;
  vi.clearAllMocks();
});

async function fixture() {
  const paseoHome = await createTempDir("bootstrap-b70-");
  const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const detach = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  boundary.worker.mockImplementation(async () => ({
    ...createTerminalManager(),
    createTerminal: boundary.forbidden,
    adoptTerminals: async () => 0,
    closeTerminals: close,
    detach,
  }));
  const reap = vi.fn<ManagedProcessRegistry["reapStale"]>().mockResolvedValue({
    checked: 0,
    removed: 0,
    dead: 0,
    terminated: 0,
    mismatched: 0,
    errors: [],
  });
  const config: PaseoDaemonConfig = {
    paseoHome,
    agentStoragePath: path.join(paseoHome, "agents"),
    daemonVersion: "0.22.4",
    listen: "127.0.0.1:0",
    corsAllowedOrigins: ["https://client.invalid"],
    mcpEnabled: false,
    mcpDebug: false,
    relayEnabled: false,
    idleRuntimeCleanup: false,
    pluginsEnabled: false,
    enableTerminalAgentHooks: false,
    git: { maxProcessesPerSecond: 2, maxProcessConcurrency: 1 },
    agentClients: {},
    managedProcesses: {
      record: async () => {
        throw new Error("record not expected");
      },
      remove: async () => {
        throw new Error("remove not expected");
      },
      list: async () => [],
      reapStale: reap,
    },
  };
  const speech = createSpeechService({ logger });
  const stopSpeech = vi.spyOn(speech, "stop");
  const dependencies: PaseoDaemonDependencies = {
    builtinPlugins: new BuiltinPluginLoader(paseoHome, []),
    lazyTerminalWorker: true,
    speechService: { ...speech, start: boundary.forbidden },
    startOwnerListener: async () => {
      throw new Error("owner listener not expected");
    },
    getTailscaleNetwork: () => ({ addresses: [], otherAddresses: new Set() }),
  };
  const assemble = (changes: Partial<PaseoDaemonConfig> = {}) =>
    createPaseoDaemon({ ...config, ...changes }, logger, dependencies);
  return { assemble, config, paseoHome, close, detach, stopSpeech, reap };
}

function handles(index: number) {
  const database = boundary.databases[index];
  const timeline = boundary.timelines[index];
  if (!database || !timeline) throw new Error(`Missing bootstrap stores for attempt ${index}`);
  return { database, timeline };
}

async function expectStoresClosed(index: number) {
  const { database, timeline } = handles(index);
  expect(() => database.read((sql) => sql.get("SELECT 1"))).toThrow(DatabaseClosedError);
  await expect(timeline.describe(scope)).rejects.toThrow(TimelineClosedError);
}

test("assembles the real stores without listening, removes only obsolete timelines and preserves the server identity across shutdown", async () => {
  const { assemble, paseoHome, close, detach, stopSpeech } = await fixture();
  const legacy = path.join(paseoHome, "agent-timelines");
  await mkdir(legacy);
  await writeFile(path.join(legacy, "old.json"), "obsolete");
  await writeFile(path.join(paseoHome, "server-id"), "srv_offline\n");
  const instance = await assemble();
  try {
    expect(instance.getListenTarget()).toBeNull();
    expect(instance.getOwnerEndpoint()).toBeUndefined();
    expect(instance.getServerId()).toBe("srv_offline");
    expect(existsSync(legacy)).toBe(false);
    expect(boundary.acquire).toHaveBeenCalledWith(
      expect.objectContaining({ socketBaseDir: path.join(paseoHome, "run") }),
    );
    expect(boundary.worker).toHaveBeenCalledWith(
      expect.objectContaining({ paseoHome, eagerLaunch: false, paseoVersion: "0.22.4" }),
    );
    expect(instance.agentManager.isPaseoToolsEnabled()).toBe(false);
    expect(boundary.catalog).toHaveBeenCalledWith(null);
    await expect(instance.agentStorage.listAll()).resolves.toEqual([]);
    const { database, timeline } = handles(0);
    const tables = database.read((sql) =>
      sql.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'"),
    );
    expect(tables.map((row) => row.name)).toEqual(
      expect.arrayContaining([
        "timeline_scopes",
        "agent_message_queue_items",
        "agent_subscriptions",
        "mcp_server_credentials",
      ]),
    );
    const head = await timeline.create(scope);
    await expect(timeline.describe(scope)).resolves.toEqual(head);
  } finally {
    await instance.stop({ keepTerminals: true });
  }
  expect(detach).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  expect(stopSpeech).toHaveBeenCalledTimes(1);
  expect(boundary.shutdown).toHaveBeenCalledTimes(1);
  expect(boundary.release).toHaveBeenCalledTimes(1);
  await expectStoresClosed(0);
  await expect(
    instance.agentManager.createAgent({ provider: "offline", cwd: paseoHome }, scope.agentId, {
      workspaceId: undefined,
    }),
  ).rejects.toThrow(AgentManagerShuttingDownError);
  const next = await assemble({ mcpEnabled: true, mcpInjectIntoAgents: true });
  try {
    expect(next.getServerId()).toBe("srv_offline");
    expect(next.agentManager.isPaseoToolsEnabled()).toBe(true);
    expect(boundary.catalog).toHaveBeenCalledWith(expect.any(Function));
    const catalogFactory = boundary.catalog.mock.calls.at(-1)?.[0];
    if (!catalogFactory) throw new Error("Provider did not receive the enabled tool catalog");
    const manifest: Pick<PaseoToolCatalog, "tools"> = catalogFactory();
    expect([...manifest.tools.keys()]).toContain("list_agents");
  } finally {
    await next.stop();
  }
  expect(close).toHaveBeenCalledTimes(1);
  expect(detach).toHaveBeenCalledTimes(1);
  await expectStoresClosed(1);
  expect(await readFile(path.join(paseoHome, "server-id"), "utf8")).toBe("srv_offline\n");
});

test("releases a failed assembly even when releasing the launcher rejects, then rebuilds in the same home", async () => {
  const { assemble, paseoHome } = await fixture();
  const failure = new Error("terminal backend failed during handoff");
  boundary.worker.mockRejectedValueOnce(failure);
  boundary.release.mockRejectedValueOnce(new Error("launcher already gone"));
  await expect(assemble()).rejects.toBe(failure);
  await expectStoresClosed(0);
  expect(boundary.release).toHaveBeenCalledTimes(1);
  expect(boundary.providers).not.toHaveBeenCalled();
  const id = (await readFile(path.join(paseoHome, "server-id"), "utf8")).trim();
  expect(id).toMatch(/^srv_[A-Za-z0-9_-]{12}$/);
  const recovered = await assemble();
  try {
    expect(recovered.getServerId()).toBe(id);
    expect(recovered.getListenTarget()).toBeNull();
    await expect(handles(1).timeline.describe(scope)).resolves.toBeNull();
  } finally {
    await recovered.stop();
  }
  expect(boundary.acquire).toHaveBeenCalledTimes(2);
  expect(boundary.release).toHaveBeenCalledTimes(2);
  await expectStoresClosed(1);
});

test("a failed launcher acquisition leaves the existing home untouched; a bad extra listener unwinds the opened stores", async () => {
  const { assemble, paseoHome, reap } = await fixture();
  const old = path.join(paseoHome, "agent-timelines");
  await mkdir(old);
  const failure = new Error("launcher refused lease");
  boundary.acquire.mockRejectedValueOnce(failure);
  await expect(assemble()).rejects.toBe(failure);
  expect(existsSync(old)).toBe(true);
  expect(boundary.databases).toHaveLength(0);
  expect(boundary.release).not.toHaveBeenCalled();
  expect(reap).not.toHaveBeenCalled();
  await expect(assemble({ listen: "127.0.0.1:0,127.0.0.1:65536" })).rejects.toThrow(
    "Invalid extra TCP listen address: 127.0.0.1:65536",
  );
  expect(existsSync(old)).toBe(false);
  expect(reap).toHaveBeenCalledTimes(1);
  expect(boundary.worker).not.toHaveBeenCalled();
  await expectStoresClosed(0);
  expect(boundary.release).toHaveBeenCalledTimes(1);
});

test("survives best-effort maintenance failures and reports terminal close failure only after releasing the rest of the runtime", async () => {
  const { assemble, close, detach, reap, stopSpeech } = await fixture();
  reap.mockRejectedValueOnce(new Error("ledger unavailable"));
  boundary.skills.mockRejectedValueOnce(new Error("read-only skills directory"));
  const instance = await assemble();
  const failure = new Error("terminal worker did not acknowledge close");
  close.mockRejectedValueOnce(failure);
  await expect(instance.stop()).rejects.toBe(failure);
  expect(reap).toHaveBeenCalledTimes(1);
  expect(boundary.skills).toHaveBeenCalledTimes(1);
  expect(stopSpeech).toHaveBeenCalledTimes(1);
  expect(detach).not.toHaveBeenCalled();
  expect(boundary.shutdown).toHaveBeenCalledBefore(close);
  expect(close).toHaveBeenCalledBefore(stopSpeech);
  expect(stopSpeech).toHaveBeenCalledBefore(boundary.release);
  await expectStoresClosed(0);
  await expect(instance.stop()).resolves.toBeUndefined();
  expect(close).toHaveBeenCalledTimes(2);
  expect(stopSpeech).toHaveBeenCalledTimes(2);
  await expectStoresClosed(0);
  expect(boundary.acquire).toHaveBeenCalledTimes(1);
});

test("a provider shutdown rejection still closes the database and releases the lease before cleanup is retried", async () => {
  const { assemble, close, stopSpeech } = await fixture();
  const instance = await assemble();
  const failure = new Error("provider failed to drain");
  boundary.shutdown.mockRejectedValueOnce(failure);
  await expect(instance.stop()).rejects.toBe(failure);
  expect(close).not.toHaveBeenCalled();
  expect(stopSpeech).not.toHaveBeenCalled();
  expect(boundary.release).toHaveBeenCalledTimes(1);
  await expectStoresClosed(0);
  await instance.stop({ keepTerminals: true });
  expect(stopSpeech).toHaveBeenCalledTimes(1);
  expect(boundary.shutdown).toHaveBeenCalledTimes(2);
  expect(close).not.toHaveBeenCalled();
  await expectStoresClosed(0);
});
