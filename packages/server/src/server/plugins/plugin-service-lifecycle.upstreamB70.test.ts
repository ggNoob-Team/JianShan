import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { defineRpc, defineSettings, defineSubscription, settingsRpc } from "@getpaseo/plugin";
import {
  defineAgentTool,
  type PluginHookAgent,
  type PluginServerContext,
  type PluginServerContribution,
  type TunnelProviderRegistration,
} from "@getpaseo/plugin/server";
import type {
  ProviderEvent,
  ProviderRegistration,
  ProviderUpdateReport,
} from "@getpaseo/plugin/server/provider";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { loadPersistedConfig } from "../persisted-config.js";
import { TunnelManager } from "../tunnels/index.js";
import { BuiltinPluginLoader } from "./builtin/index.js";
import { evaluateBundle } from "./bundle-evaluator.js";
import { compileDirectoryPlugin } from "./compiler.js";
import { PluginService } from "./index.js";
import { InternalPluginChild } from "./internal-child.js";
import { ManagedPluginSources } from "./managed-source.js";
import { acquireNpm, resolveNpm, type NpmArtifact } from "./managed-source/npm.js";
import { readPluginManifest } from "./manifest.js";
import { PluginRuntime } from "./runtime.js";
import {
  bindTestSessionHost,
  createPluginTestStore,
} from "./test-fixtures/plugin-service-harness.js";

// Both the compiler and npm normally launch subprocesses. Only synthesize their
// artifacts: manifest parsing, staging, verification and activation stay real.
vi.mock("./compiler.js", () => ({
  compileDirectoryPlugin: vi.fn<typeof compileDirectoryPlugin>(),
}));
vi.mock("./bundle-evaluator.js", () => ({ evaluateBundle: vi.fn<typeof evaluateBundle>() }));
vi.mock(import("./managed-source/npm.js"), async (original) => ({
  ...(await original()),
  acquireNpm: vi.fn<typeof acquireNpm>(),
  resolveNpm: vi.fn<typeof resolveNpm>(),
}));

const logger = createTestLogger();
const version = "0.22.4";
const packageName = "offline-review";
const source = `npm:${packageName}@1.0.0`;
let home: string;
const services: PluginService[] = [];
const blocked = vi.fn((): never => {
  throw new Error("Unexpected network request");
});

function artifact(revision: string): NpmArtifact {
  return {
    version: revision,
    resolved: `https://artifacts.invalid/${revision}.tgz`,
    integrity: `fixture-${revision}`,
  };
}
async function manifest(directory: string, id: string, name: string) {
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "paseo-plugin.json"),
    JSON.stringify({ id, name, requirements: { paseo: ">=0.22.0" } }),
  );
  return directory;
}
async function stagePackage(root: string, revision: string) {
  const metadata = artifact(revision);
  const key = `node_modules/${packageName}`;
  const directory = await manifest(path.join(root, key), "review", `Review ${revision}`);
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ dependencies: { [packageName]: revision } }),
  );
  await writeFile(
    path.join(root, "package-lock.json"),
    JSON.stringify({ lockfileVersion: 3, packages: { [key]: metadata } }),
  );
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({ name: packageName, version: revision }),
  );
  return { packageName, ...metadata };
}

beforeEach(async () => {
  home = await createTempDir("plugin-service-b70-", { cleanup: "manual" });
  vi.stubGlobal("fetch", blocked);
  vi.mocked(compileDirectoryPlugin).mockImplementation(async (directory) => {
    const descriptor = await readPluginManifest(directory);
    return {
      manifest: descriptor,
      serverBundle: descriptor.name ?? descriptor.id,
      clientBundle: `ui:${descriptor.name}`,
    };
  });
  vi.mocked(acquireNpm).mockImplementation(async (request, root, target) => {
    if (request !== `npm:${packageName}@${target?.version ?? "1.0.0"}`)
      throw new Error(`Unexpected package ${request}`);
    return stagePackage(root, target?.version ?? "1.0.0");
  });
  vi.mocked(resolveNpm).mockResolvedValue(artifact("2.0.0"));
});

afterEach(async () => {
  try {
    for (const service of services.splice(0)) await service.stopAllPlugins();
    expect(blocked).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    await removeTempDir(home);
  }
});

const revisionRpc = defineRpc({
  name: "review.describe",
  input: z.object({ topic: z.string().trim().min(1) }),
  output: z.string(),
});
function readRevision(service: PluginService, id = "review") {
  return service.invokePluginRpc(id, revisionRpc.name, { topic: "  state  " });
}

// InternalPluginChild runs createPluginWorker over an in-memory channel. The
// initialize packet identifies the fixture; its bundle is data, never evaluated.
function configured() {
  const store = createPluginTestStore(home);
  const managedSources = new ManagedPluginSources(home);
  const lifecycle: string[] = [];
  const failures = new Set<string>();
  const children: InternalPluginChild[] = [];
  const onFailure = vi.fn<(failure: { pluginId: string; reason: string }) => void>();
  const settingsDirectory = path.join(home, "settings");
  const runtime = new PluginRuntime(logger, version, {
    settingsDirectory,
    spawnChild() {
      let name = "";
      const child = new InternalPluginChild((server) => {
        if (!name) throw new Error("Missing initialization identity");
        lifecycle.push(`start:${name}`);
        if (failures.has(name)) throw new Error(`Activation refused: ${name}`);
        server.handle(revisionRpc, ({ topic }) => `${name}:${topic}`);
        server.addHook("command.run.before", async ({ request }) => ({
          ...request,
          env: { ...request.env, REVIEW: name },
        }));
        return () => {
          lifecycle.push(`stop:${name}`);
        };
      });
      const send = child.send.bind(child);
      child.send = (message, callback) => {
        if (message.type === "initialize") name = message.bundle;
        return send(message, callback);
      };
      children.push(child);
      return child;
    },
  });
  const service = bindTestSessionHost(
    new PluginService(logger, store, version, {
      runtime,
      settingsDirectory,
      managedSources,
      onRequiredPluginFailure: onFailure,
    }),
  );
  services.push(service);
  return { service, store, failures, lifecycle, onFailure, managedSources, children };
}

// A synthetic built-in exercises the service-owned runtime's live settings and
// tunnel callbacks. There are no configured directory sources in this harness.
async function builtin(contribute: PluginServerContribution) {
  const root = path.join(home, "builtins");
  await manifest(path.join(root, "review"), "review", "Review");
  vi.mocked(evaluateBundle).mockReturnValue(contribute);
  const store = createPluginTestStore(home);
  const tunnels = new TunnelManager({ logger });
  const service = bindTestSessionHost(
    new PluginService(logger, store, version, {
      builtinPlugins: new BuiltinPluginLoader(root, ["review"]),
      settingsDirectory: path.join(home, "settings"),
      tunnelManager: tunnels,
    }),
  );
  services.push(service);
  await service.start();
  expect(service.catalog()).toMatchObject([{ id: "review", clientBundle: "ui:Review" }]);
  return { service, store, tunnels };
}

async function reviewed(service: PluginService) {
  const [preview] = await service.previewUpdates({ pluginId: "review" });
  expect(preview).toMatchObject({
    id: "review",
    outcome: "update",
    current: { currentRevision: "1.0.0" },
    target: { kind: "npm", ...artifact("2.0.0") },
  });
  if (!preview?.proposal) throw new Error("Expected a reviewed installation proposal");
  return preview.proposal;
}

function beforeSetup(service: PluginService) {
  return service.before("command.run.before", {
    cwd: home,
    workspaceId: "workspace",
    command: "fixture",
    purpose: "setup",
    env: { PRESERVE: "yes" },
  });
}

test("a live config rejection rolls back a required update and its RPCs, then the same reviewed change commits once", async () => {
  const { service, store, lifecycle, onFailure } = configured();
  await service.start();
  const first = await service.installSource({ source });
  expect(first).toMatchObject({
    id: "review",
    status: "running",
    name: "Review 1.0.0",
    installation: { currentRevision: "1.0.0" },
  });
  await service.setPluginRequired(first.id, true);
  const proposal = await reviewed(service);
  const unbind = store.onApply((next) => {
    if (next.plugins?.review?.path !== first.path)
      throw new Error("configuration owner rejected revision");
    return () => {};
  });
  await expect(service.applyUpdates([proposal])).resolves.toEqual([
    { id: "review", outcome: "error", error: "configuration owner rejected revision" },
  ]);
  unbind();
  expect(lifecycle).toEqual([
    "start:Review 1.0.0",
    "stop:Review 1.0.0",
    "start:Review 2.0.0",
    "stop:Review 2.0.0",
    "start:Review 1.0.0",
  ]);
  expect(loadPersistedConfig(home).plugins?.review).toMatchObject({
    path: first.path,
    required: true,
  });
  expect(await readdir(path.dirname(proposal.expected.installationRoot))).toEqual([
    path.basename(proposal.expected.installationRoot),
  ]);
  await expect(readRevision(service)).resolves.toBe("Review 1.0.0:state");
  await expect(beforeSetup(service)).resolves.toMatchObject({
    env: { PRESERVE: "yes", REVIEW: "Review 1.0.0" },
  });
  const [updated, stale] = await service.applyUpdates([proposal, proposal]);
  expect(updated).toMatchObject({
    outcome: "updated",
    plugin: { required: true, status: "running", installation: { currentRevision: "2.0.0" } },
  });
  expect(stale).toEqual({
    id: "review",
    outcome: "error",
    error: "Plugin review changed since review; check again",
  });
  expect(existsSync(first.path)).toBe(false);
  expect(loadPersistedConfig(home).plugins?.review?.path).toBe(updated?.plugin?.path);
  expect(await readRevision(service)).toBe("Review 2.0.0:state");
  expect(onFailure).not.toHaveBeenCalled();
});

test("an invalid staged dependency is discarded before stopping the active revision; cleanup warnings do not undo an accepted update", async () => {
  const { service, lifecycle, managedSources } = configured();
  await service.start();
  const first = await service.installSource({ source });
  const proposal = await reviewed(service);
  vi.mocked(acquireNpm).mockImplementationOnce(async (_request, root) =>
    stagePackage(root, "2.1.0"),
  );
  await expect(service.applyUpdates([proposal])).resolves.toEqual([
    { id: "review", outcome: "error", error: "Preparation changed the reviewed npm artifact" },
  ]);
  expect(lifecycle).toEqual(["start:Review 1.0.0"]);
  expect(await readRevision(service)).toBe("Review 1.0.0:state");
  const remove = vi
    .spyOn(managedSources, "removeVersion")
    .mockRejectedValueOnce(new Error("directory busy"));
  await expect(service.applyUpdates([proposal])).resolves.toMatchObject([
    {
      outcome: "updated",
      warning: "Plugin updated, but previous installation cleanup failed: directory busy",
      plugin: { status: "running", name: "Review 2.0.0" },
    },
  ]);
  expect(remove).toHaveBeenCalledWith("review", first.path);
  expect(existsSync(first.path)).toBe(true);
  expect(await readRevision(service)).toBe("Review 2.0.0:state");
  await service.removePlugin("review");
  expect(existsSync(path.dirname(proposal.expected.installationRoot))).toBe(false);
  expect(loadPersistedConfig(home).plugins?.review).toBeUndefined();
});

test("a required replacement and restoration failure report both causes and close launch admission exactly once", async () => {
  const { service, failures, onFailure, store } = configured();
  await service.start();
  const original = await service.installSource({ source });
  await service.setPluginRequired("review", true);
  const proposal = await reviewed(service);
  failures.add("Review 2.0.0");
  failures.add("Review 1.0.0");
  await expect(service.applyUpdates([proposal])).resolves.toEqual([
    {
      id: "review",
      outcome: "error",
      error:
        "Update failed: Activation refused: Review 2.0.0; restoring previous plugin also failed: Activation refused: Review 1.0.0",
    },
  ]);
  expect(store.get().plugins?.review?.path).toBe(original.path);
  await expect(service.listPlugins()).resolves.toMatchObject([
    { id: "review", required: true, status: "failed", error: "Activation refused: Review 1.0.0" },
  ]);
  await expect(service.reloadPlugin("review")).rejects.toThrow("Activation refused: Review 1.0.0");
  expect(onFailure.mock.calls).toEqual([
    [{ pluginId: "review", reason: "Activation refused: Review 1.0.0" }],
  ]);
  await expect(beforeSetup(service)).rejects.toThrow(
    "A required plugin failed; daemon is shutting down",
  );
});

test("failed install removes staged state, and a disabled update does not start a worker until explicitly enabled", async () => {
  const { service, failures, store, lifecycle } = configured();
  await service.start();
  failures.add("Review 1.0.0");
  await expect(service.installSource({ source })).rejects.toThrow(
    "Activation refused: Review 1.0.0",
  );
  expect(store.get().plugins?.review).toBeUndefined();
  expect(await readdir(path.join(home, "plugins", "review"))).toEqual([]);
  failures.clear();
  const initial = await service.installSource({ source });
  await service.disablePlugin("review");
  await expect(service.reloadPlugin("review")).rejects.toThrow("Plugin is disabled: review");
  const proposal = await reviewed(service);
  await expect(service.applyUpdates([proposal])).resolves.toMatchObject([
    {
      id: "review",
      outcome: "updated",
      plugin: { name: "Review 2.0.0", status: "disabled", enabled: false },
    },
  ]);
  expect(existsSync(initial.path)).toBe(false);
  expect(lifecycle).toEqual(["start:Review 1.0.0", "start:Review 1.0.0", "stop:Review 1.0.0"]);
  await expect(service.enablePlugin("review")).resolves.toMatchObject({
    status: "running",
    name: "Review 2.0.0",
  });
  expect(await readRevision(service)).toBe("Review 2.0.0:state");
});

test("required reload preflight preserves the existing route, while a later optional activation failure is repairable on disk", async () => {
  const { service, failures, lifecycle, store, onFailure } = configured();
  const directory = await manifest(path.join(home, "sources", "review"), "review", "Local");
  await service.start();
  await service.installSource({ source: `${path.dirname(directory)}:review` });
  await service.setPluginRequired("review", true);
  vi.mocked(compileDirectoryPlugin).mockRejectedValueOnce(new Error("missing entry dependency"));
  await expect(service.reloadPlugin("review")).rejects.toThrow("missing entry dependency");
  expect(await readRevision(service)).toBe("Local:state");
  expect(lifecycle).toEqual(["start:Local"]);
  await expect(store.patch({ pluginsEnabled: false })).rejects.toThrow(
    "Cannot disable plugins while required plugins are enabled: review",
  );
  await service.setPluginRequired("review", false);
  failures.add("Local");
  await expect(service.reloadPlugin("review")).rejects.toThrow("Activation refused: Local");
  await expect(service.setPluginRequired("review", true)).rejects.toThrow(
    'Cannot mark failed plugin "review" as required',
  );
  await manifest(directory, "review", "Repaired");
  await expect(service.reloadPlugin("review")).resolves.toMatchObject({
    status: "running",
    name: "Repaired",
    required: false,
  });
  expect(await readRevision(service)).toBe("Repaired:state");
  expect(onFailure).not.toHaveBeenCalled();
  expect(await service.previewUpdates({ pluginId: "review" })).toEqual([
    {
      id: "review",
      outcome: "local",
      current: { identity: { kind: "directory", path: directory } },
      links: [],
    },
  ]);
  await service.removePlugin("review");
  expect(existsSync(path.join(directory, "paseo-plugin.json"))).toBe(true);
});

test("the global switch reopens only enabled routes and preserves the disabled source across another configuration write", async () => {
  const { service, store, lifecycle } = configured();
  const a = await manifest(path.join(home, "first"), "first", "First");
  const b = await manifest(path.join(home, "second"), "second", "Second");
  await store.patch({
    plugins: {
      first: { source: "directory", path: a },
      second: { source: "directory", path: b, enabled: false },
    },
  });
  const updates: string[] = [];
  const off = service.subscribe((pluginId) => {
    updates.push(pluginId);
  });
  await service.start();
  await service.start();
  expect(updates).toEqual(["first"]);
  await store.patch({ pluginsEnabled: false });
  // statusSources runs in the service lifecycle queue after the global switch.
  expect(
    (await service.statusSources()).map(({ id, path: sourcePath }) => [id, sourcePath]),
  ).toEqual([
    ["first", a],
    ["second", b],
  ]);
  await expect(readRevision(service, "first")).rejects.toThrow("Plugin is not available: first");
  await expect(service.setPluginRequired("first", true)).rejects.toThrow(
    "Cannot mark a plugin as required while plugins are disabled",
  );
  await store.patch({ pluginsEnabled: true });
  await service.statusSources();
  expect(await readRevision(service, "first")).toBe("First:state");
  expect(updates).toEqual(["first", "first", "second", "first", "second"]);
  off();
  expect(lifecycle).toEqual(["start:First", "stop:First", "start:First"]);
  expect(await service.listPlugins()).toMatchObject([
    { id: "first", status: "running" },
    { id: "second", enabled: false, status: "disabled" },
  ]);
  await service.enablePlugin("second");
  expect(await readRevision(service, "second")).toBe("Second:state");
  expect(updates).toHaveLength(5);
});

test("required startup failure tears down the healthy sibling; a repaired configuration can boot in a fresh service", async () => {
  const { store, failures, service, lifecycle, onFailure } = configured();
  const a = await manifest(path.join(home, "first"), "one", "Active");
  const b = await manifest(path.join(home, "second"), "two", "Guard");
  await store.patch({
    plugins: {
      one: { source: "directory", path: a, enabled: true },
      two: { source: "directory", path: b, enabled: true, required: true },
    },
  });
  failures.add("Guard");
  await expect(service.start()).rejects.toThrow(
    "Required plugin failed to start: two (Activation refused: Guard)",
  );
  expect(lifecycle.filter((event) => event.startsWith("stop:"))).toEqual(["stop:Active"]);
  expect(onFailure).not.toHaveBeenCalled();
  const recovered = configured();
  await recovered.store.patch({ plugins: loadPersistedConfig(home).plugins });
  await recovered.service.start();
  expect(await readRevision(recovered.service, "one")).toBe("Active:state");
  expect(await readRevision(recovered.service, "two")).toBe("Guard:state");
  expect((await recovered.service.listPlugins()).map(({ id, required }) => [id, required])).toEqual(
    [
      ["one", false],
      ["two", true],
    ],
  );
});

const preference = defineSettings({
  id: "review",
  scope: "host",
  version: 1,
  schema: z.object({ team: z.string().min(1, "A team is required").default("core") }),
});
const settings = settingsRpc(preference.id);
const watchTeam = defineSubscription({
  name: "review.teams",
  input: z.object({ label: z.string() }),
  event: z.string(),
});

function teamPlugin(teardown: string[], discoveries: string[]): PluginServerContribution {
  return (server) => {
    const prefs = server.registerSettings(preference);
    server.handle(watchTeam, ({ label }, { push, signal }) => {
      const stop = prefs.subscribe(async (state) => {
        if (state.status === "ready") await push(`${label}:${state.values.team}`);
      });
      return async () => {
        teardown.push(`${label}:${signal.aborted}`);
        await stop();
      };
    });
    server.registerUsageSource({
      id: "team-quota",
      label: "Team quota",
      input: z.string(),
      async discover(scope) {
        const state = await prefs.read();
        if (state.status !== "ready") throw new Error(state.error);
        const team = state.values.team;
        discoveries.push(`${scope.kind}:${team}`);
        return [{ key: team, label: team, input: team }];
      },
      async fetch(input) {
        const team = z.string().parse(input);
        return {
          status: "available",
          planLabel: team,
          windows: [{ id: "week", label: "Week", usedPct: team === "core" ? 10 : 65 }],
        };
      },
    });
    return () => {
      teardown.push("plugin");
    };
  };
}

test("a settings write updates live subscriptions and usage discovery, while invalid and stale writes do not broadcast", async () => {
  const teardown: string[] = [];
  const discoveries: string[] = [];
  const { service } = await builtin(teamPlugin(teardown, discoveries));
  const settingsChanged = vi.fn<(plugin: string, setting: string) => void>();
  const off = service.subscribeSettings(settingsChanged);
  const first = service.subscribePluginRpc("review", watchTeam.name, { label: "one" });
  const second = service.subscribePluginRpc("review", watchTeam.name, { label: "two" });
  await Promise.all([first.ready, second.ready]);
  const event = vi.fn<(entry: unknown) => void>();
  const closed = vi.fn<(reason?: string) => void>();
  first.attach({ event, closed });
  const initial = await service.invokePluginRpc("review", settings.read.name, {});
  expect(initial).toEqual({ status: "ready", revision: "missing", values: { team: "core" } });
  await expect(service.listUsageReports()).resolves.toMatchObject([
    {
      id: "team-quota:core",
      report: { status: "available", planLabel: "core", windows: [{ usedPct: 10 }] },
    },
  ]);
  await expect(
    service.invokePluginRpc("review", settings.write.name, {
      revision: "missing",
      values: { team: "" },
    }),
  ).resolves.toEqual({ status: "invalid", error: "A team is required" });
  const result = settings.write.output.parse(
    await service.invokePluginRpc("review", settings.write.name, {
      revision: "missing",
      values: { team: "docs" },
    }),
  );
  if (result.status !== "saved") throw new Error(result.error);
  expect(result.values).toEqual({ team: "docs" });
  expect(result.revision).toMatch(/^[0-9a-f]{64}$/);
  await expect(
    service.invokePluginRpc("review", settings.write.name, {
      revision: "missing",
      values: { team: "old" },
    }),
  ).resolves.toEqual({
    status: "conflict",
    error: "Settings changed on another client. Reload before saving again.",
  });
  second.attach({ event, closed });
  expect(event.mock.calls).toEqual([["one:docs"], ["two:docs"]]);
  expect(settingsChanged.mock.calls).toEqual([["review", "review"]]);
  expect(await readFile(path.join(home, "settings", "review", "review.json"), "utf8")).toBe(
    JSON.stringify({ version: 1, values: { team: "docs" } }),
  );
  await expect(service.listUsageReports()).resolves.toMatchObject([
    { id: "team-quota:docs", report: { planLabel: "docs", windows: [{ usedPct: 65 }] } },
  ]);
  expect(discoveries).toEqual(["global:core", "global:docs"]);
  first.release();
  first.release();
  off();
  await expect(
    service.invokePluginRpc("review", settings.reset.name, { revision: result.revision }),
  ).resolves.toMatchObject({ status: "saved", values: { team: "core" } });
  expect(event.mock.calls).toEqual([["one:docs"], ["two:docs"], ["two:core"]]);
  expect(settingsChanged).toHaveBeenCalledTimes(1);
  await service.stopAllPlugins();
  expect(closed.mock.calls).toEqual([["Plugin stopped: review"]]);
  expect(teardown).toEqual(["one:true", "two:true", "plugin"]);
});

function localProvider(events: string[]): ProviderRegistration {
  let current = "1.0";
  return {
    id: "offline-tools",
    label: "Offline tools",
    catalogRefresh: "on_demand",
    async getCatalogCacheKey(options) {
      return options.scope === "global" ? `shared:${current}` : `${options.cwd}:${current}`;
    },
    async status({ launch }) {
      return launch
        ? { available: true, diagnostic: launch.command }
        : { available: false, diagnostic: "Missing launch" };
    },
    installation: {
      installUrl: "https://setup.invalid/guide",
      updateUrl: "https://setup.invalid/update",
      async inspect() {
        return { status: "installed", version: current };
      },
      async checkForUpdates({ installedVersion }) {
        return installedVersion === "2.0"
          ? { status: "current" }
          : { status: "available", versions: ["2.0"], message: `from ${installedVersion}` };
      },
      async update({ report }) {
        report({ type: "stdout", text: `replacing ${current}` });
        current = "2.0";
        report({ type: "message", text: "ready" });
        return { status: "succeeded", message: current };
      },
    },
    async connect({ versions }) {
      if (!versions.includes(1)) throw new Error("version 1 required");
      const listeners = new Set<(event: ProviderEvent) => void>();
      return {
        version: 1,
        capabilities: [],
        onEvent(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
            events.push("unsubscribed");
          };
        },
        async send(input) {
          if (input.type !== "catalog" || input.requestId === "refused")
            throw new Error("catalog refused");
          for (const listener of listeners)
            listener({
              type: "catalog",
              requestId: input.requestId,
              catalog: { models: [], modes: [], defaultModel: current },
            });
        },
        async close() {
          events.push(`closed:${listeners.size}`);
        },
      };
    },
  };
}

test("provider registration exposes an updated installation and correlates accepted and refused requests through the worker", async () => {
  const events: string[] = [];
  const { service } = await builtin((server) => {
    server.registerProvider(localProvider(events));
    return () => {
      events.push("cleaned");
    };
  });
  const [registration] = service.getProviderRegistrations();
  if (!registration?.installation) throw new Error("No contributed installation");
  expect(registration).toMatchObject({
    id: "offline-tools",
    label: "Offline tools",
    catalogRefresh: "on_demand",
  });
  await expect(registration.status?.({})).resolves.toEqual({
    available: false,
    diagnostic: "Missing launch",
  });
  await expect(
    registration.status?.({ launch: { command: "in-memory", args: [], env: {} } }),
  ).resolves.toEqual({ available: true, diagnostic: "in-memory" });
  const { signal } = new AbortController();
  const installation = registration.installation;
  expect(await installation.inspect?.({ signal })).toEqual({ status: "installed", version: "1.0" });
  expect(await registration.getCatalogCacheKey?.({ scope: "global" })).toBe("shared:1.0");
  expect(await installation.checkForUpdates?.({ signal, installedVersion: "1.0" })).toEqual({
    status: "available",
    versions: ["2.0"],
    message: "from 1.0",
  });
  const report = vi.fn<(value: ProviderUpdateReport) => void>();
  expect(await installation.update?.({ signal, report })).toEqual({
    status: "succeeded",
    message: "2.0",
  });
  expect(report.mock.calls).toEqual([
    [{ type: "stdout", text: "replacing 1.0" }],
    [{ type: "message", text: "ready" }],
  ]);
  expect(await installation.checkForUpdates?.({ signal, installedVersion: "2.0" })).toEqual({
    status: "current",
  });
  expect(await registration.getCatalogCacheKey?.({ scope: "workspace", cwd: home })).toBe(
    `${home}:2.0`,
  );
  await expect(registration.connect({ versions: [2], capabilities: [] })).rejects.toThrow(
    "version 1 required",
  );
  const connection = await registration.connect({ versions: [1], capabilities: [] });
  const listener = vi.fn<(event: ProviderEvent) => void>();
  connection.onEvent(listener);
  await expect(connection.send({ type: "catalog", requestId: "refused" })).rejects.toThrow(
    "catalog refused",
  );
  await connection.send({ type: "catalog", requestId: "accepted" });
  expect(listener.mock.calls).toEqual([
    [
      {
        type: "catalog",
        requestId: "accepted",
        catalog: { models: [], modes: [], defaultModel: "2.0" },
      },
    ],
  ]);
  await connection.close();
  const stale = service.subscribeProviderRegistrations(() => {
    events.push("withdrawn");
  });
  await service.stopAllPlugins();
  stale();
  expect(events).toEqual(["unsubscribed", "closed:0", "withdrawn", "cleaned"]);
  await expect(registration.status?.({})).rejects.toThrow("Plugin is not available: review");
});

function registerReviewTool(server: PluginServerContext) {
  const tool = defineAgentTool({
    name: "review_ticket",
    description: "Show the current ticket",
    input: z.object({ ticket: z.number().int() }),
    async execute({ ticket }, { agent, notifications }) {
      const sent = await notifications.send({
        title: "Review",
        body: `Ticket ${ticket}`,
        key: `ticket-${ticket}`,
        open: { type: "agent", agentId: agent.id },
      });
      return { text: `${agent.title}: ${ticket}`, structuredContent: { delivery: sent.status } };
    },
  });
  server.addHook("agent.open.before", async ({ request }) => ({
    ...request,
    tools: [tool],
    env: { ...request.env, PROJECT: request.workspaceId ?? "none" },
  }));
  return () => {};
}

test("agent session launch attaches a scoped tool, deduplicates worker notifications and revokes calls after detaching", async () => {
  const { service } = await builtin(registerReviewTool);
  const agent: PluginHookAgent = {
    id: "agent-1",
    provider: "fixture",
    cwd: home,
    workspaceId: "wk",
    background: false,
    parentAgentId: null,
    title: "Patch",
    metadata: {},
  };
  const launch = await service.openSession({
    agentId: agent.id,
    workspaceId: agent.workspaceId,
    provider: agent.provider,
    cwd: home,
    reason: "create",
    purpose: "interactive",
    title: agent.title,
    background: false,
    labels: {},
    metadata: {},
    capabilities: { tools: true, disabledTools: [], appendSystemPrompt: false, mcpServers: false },
    env: { TEAM: "docs" },
    mcpServers: {},
    tools: [],
  });
  expect(launch.env).toEqual({ TEAM: "docs", PROJECT: "wk" });
  service.sessionLaunched(agent.id);
  expect(service.sessionTools(agent.id)).toMatchObject([
    { name: "review_ticket", pluginId: "review", description: "Show the current ticket" },
  ]);
  const [tool] = launch.tools;
  if (!tool) throw new Error("Missing review tool");
  const call = () =>
    service.callTool(tool.pluginId, tool.pluginInstanceId, agent, tool.name, { ticket: 17 });
  expect(await call()).toEqual({ text: "Patch: 17", structuredContent: { delivery: "sent" } });
  expect(await call()).toEqual({
    text: "Patch: 17",
    structuredContent: { delivery: "deduplicated" },
  });
  service.closeSession(agent.id);
  expect(service.sessionTools(agent.id)).toEqual([]);
  expect(await call()).toEqual({ isError: true, text: "Agent tool not attached: review_ticket" });
  await service.stopAllPlugins();
  expect(await call()).toEqual({ isError: true, text: "Plugin is not available: review" });
});

function previewProvider(aborts: string[]): TunnelProviderRegistration {
  return {
    id: "preview",
    label: "Preview",
    docsUrl: "https://preview.invalid/help",
    async status() {
      return { status: "available", detail: "memory transport" };
    },
    async open(target, { report, signal }) {
      report({ type: "connecting" });
      report({ type: "ready", url: `https://${target.id}.invalid`, stability: "ephemeral" });
      await new Promise<void>((resolve) => {
        signal.addEventListener(
          "abort",
          () => {
            aborts.push(target.id);
            resolve();
          },
          { once: true },
        );
      });
    },
  };
}

test("live tunnel registration changes propagate through IPC and release the active exposure before re-registration", async () => {
  const aborts: string[] = [];
  const switchPreview = defineRpc({
    name: "review.preview",
    input: z.boolean(),
    output: z.string(),
  });
  const { service, tunnels } = await builtin((server) => {
    let remove: (() => void) | undefined;
    server.handle(switchPreview, (enabled) => {
      if (enabled) remove = server.registerTunnelProvider(previewProvider(aborts));
      else remove?.();
      return enabled ? "active" : "inactive";
    });
    return () => {
      remove?.();
    };
  });
  const toggle = (enabled: boolean) =>
    service.invokePluginRpc("review", switchPreview.name, enabled);
  expect(await toggle(true)).toBe("active");
  await expect(tunnels.listProviders()).resolves.toEqual([
    {
      id: "preview",
      pluginId: "review",
      label: "Preview",
      docsUrl: "https://preview.invalid/help",
      availability: { status: "available", detail: "memory transport" },
    },
  ]);
  await expect(toggle(true)).rejects.toThrow("Duplicate tunnel provider ID: preview");
  const input = { providerId: "preview", host: "127.0.0.1", port: 4001 };
  await expect(tunnels.expose({ ...input, id: "first" })).resolves.toMatchObject({
    state: "ready",
    url: "https://first.invalid",
    stability: "ephemeral",
  });
  expect(await toggle(false)).toBe("inactive");
  await vi.waitFor(() => {
    expect(tunnels.getExposure("first")).toBeNull();
  });
  expect(aborts).toEqual(["first"]);
  await expect(tunnels.expose({ ...input, id: "orphan" })).rejects.toThrow(
    "Unknown tunnel provider: preview",
  );
  await toggle(true);
  await expect(tunnels.expose({ ...input, id: "second" })).resolves.toMatchObject({
    url: "https://second.invalid",
  });
  await service.stopAllPlugins();
  expect(aborts).toEqual(["first", "second"]);
  expect(tunnels.listExposures()).toEqual([]);
});

test("worktree ownership, rollback and archive checks flow through the worker without running Git", async () => {
  const handled: string[] = [];
  const { service } = await builtin((server) => {
    const detach = server.registerWorktreeManager({
      async create(request) {
        if (request.untrusted) return;
        handled.push(`create:${request.branch}`);
        return { type: "created", path: request.path };
      },
      async remove(request) {
        handled.push(`remove:${request.reason}`);
        return { type: "removed" };
      },
      async restore(request) {
        handled.push(`restore:${request.target.type}`);
        return { type: "restored", path: request.path };
      },
    });
    server.addHook("workspace.archive.before", async ({ workspace }) => {
      if (workspace.untrusted) throw new Error("cannot inspect fork");
      return { warnings: [{ code: "draft", message: `Unsaved draft in ${workspace.name}.` }] };
    });
    server.addHook("workspace.archive.after", async ({ workspace }) => {
      handled.push(`archive:${workspace.id}`);
    });
    server.addHook("worktree.create.after", async ({ worktree }) => {
      handled.push(`ready:${worktree.branch}`);
    });
    return detach;
  });
  const directory = path.join(home, "topic");
  const worktree = { branch: "topic", sourceCheckout: home, path: directory, untrusted: false };
  const options = { preferredPluginId: "review" };
  const workspace = {
    id: "ws",
    projectId: "project",
    cwd: directory,
    name: "Topic",
    archivedAt: null,
    untrusted: false,
    metadata: {},
  };
  const { signal } = new AbortController();
  expect(service.hasWorktreeManager({ ...options, operation: "restore" })).toBe(true);
  expect(
    await service.createWorktree({
      ...worktree,
      repoRoot: home,
      kind: "checkout-branch",
      slug: "topic",
      untrusted: true,
    }),
  ).toBeNull();
  expect(
    await service.createWorktree({
      ...worktree,
      repoRoot: home,
      kind: "checkout-branch",
      slug: "topic",
    }),
  ).toEqual({ pluginId: "review", path: directory });
  await service.wait("worktree.create.after", { worktree });
  expect(await service.checkWorkspaceArchive(workspace, { signal })).toEqual([
    { message: "Unsaved draft in Topic.", code: "draft", plugin: { id: "review", name: "Review" } },
  ]);
  expect(
    await service.checkWorkspaceArchive({ ...workspace, untrusted: true }, { signal }),
  ).toMatchObject([
    { code: "check_failed", message: "Couldn't check this workspace: cannot inspect fork" },
  ]);
  service.emit("workspace.archive.after", { workspace });
  await service.drainEvents();
  expect(
    await service.removeWorktree(
      {
        repoRoot: home,
        path: directory,
        branch: "topic",
        reason: "rollback",
        force: true,
        untrusted: false,
      },
      options,
    ),
  ).toEqual({ pluginId: "review" });
  expect(
    await service.restoreWorktree(
      {
        repoRoot: home,
        path: directory,
        baseRef: "main",
        target: { type: "branch", branch: "topic" },
        untrusted: false,
      },
      options,
    ),
  ).toEqual({ pluginId: "review", path: directory });
  expect(handled).toEqual([
    "create:topic",
    "ready:topic",
    "archive:ws",
    "remove:rollback",
    "restore:branch",
  ]);
  expect(existsSync(directory)).toBe(false);
});

test("a required worker exit is reported once, and disabling the failed source clears its requirement before repair", async () => {
  const { service, store, children, onFailure } = configured();
  await service.start();
  await service.installSource({ source });
  await service.setPluginRequired("review", true);
  const [worker] = children;
  if (!worker) throw new Error("No registered worker");
  worker.disconnect();
  await vi.waitFor(() => {
    expect(onFailure.mock.calls).toEqual([
      [{ pluginId: "review", reason: "Plugin process exited: review" }],
    ]);
  });
  await expect(service.listPlugins()).resolves.toMatchObject([
    { status: "failed", required: true, error: "Plugin process exited: review" },
  ]);
  await expect(service.disablePlugin("review")).resolves.toMatchObject({
    status: "disabled",
    required: false,
  });
  expect(store.get().plugins?.review?.required).toBeUndefined();
  await expect(service.setPluginRequired("review", true)).rejects.toThrow(
    'Cannot mark disabled plugin "review" as required',
  );
  expect(onFailure).toHaveBeenCalledTimes(1);
});
