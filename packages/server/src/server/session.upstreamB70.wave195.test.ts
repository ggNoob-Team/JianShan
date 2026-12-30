import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import {
  MutableDaemonConfigSchema,
  type PluginListItem,
  type PluginSourceStatusItem,
  type PluginUpdateProposal,
  type PluginUpdatePreview,
  type TunnelExposure,
} from "@getpaseo/protocol/messages";
import type { PluginRegistryIndex, PublishedPlugin } from "@getpaseo/protocol/plugin-registry";
import { expect, onTestFinished, test, vi } from "vitest";
import { createTestLogger } from "../test-utils/test-logger.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "./messages.js";
import { BufferedPluginSubscription } from "./plugins/runtime-subscription.js";
import { Session, type SessionOptions } from "./session.js";
import { createStub } from "./test-utils/class-mocks.js";
import { createPersistedWorkspaceRecord } from "./workspace-registry.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { WorkspaceScriptRuntimeStore } from "./workspace-script-runtime-store.js";

const { resolveHost } = vi.hoisted(() => ({
  resolveHost: vi.fn<(port: number) => Promise<"127.0.0.1" | "::1">>(),
}));
vi.mock("./local-service-connection.js", () => ({ resolveLocalServiceHost: resolveHost }));

type Runtime = NonNullable<SessionOptions["pluginRuntime"]>;
type ConfigStore = SessionOptions["daemonConfigStore"];
const plugin: PluginListItem = {
  id: "reader",
  path: "/virtual/extensions/reader",
  enabled: true,
  status: "running",
  name: "Reader",
};
const id = plugin.id;
const instant = "2026-12-30T01:00:00.000Z";
const remote = "https://forge.invalid/team/catalog.git";
const revision = "a".repeat(40);
const nextRevision = "b".repeat(40);

function fixture(
  options: {
    plugins?: Partial<Runtime>;
    config?: Partial<ConfigStore>;
    scripts?: Pick<
      SessionOptions,
      | "scriptRuntimeStore"
      | "terminalManager"
      | "workspaceRegistry"
      | "projectConfigStore"
      | "tunnelManager"
      | "publishScriptStatusUpdate"
    >;
  } = {},
) {
  const frames: Array<{ source: object | null; message: SessionOutboundMessage }> = [];
  const session = new Session({
    permissions: OWNER_PERMISSIONS,
    logger: createTestLogger(),
    clientId: "offline",
    clientName: "Memory session",
    clientType: "browser",
    paseoHome: "/virtual/paseo",
    onMessage(message) {
      frames.push({ source: null, message });
    },
    onMessageToSource(source, message) {
      frames.push({ source, message });
    },
    pluginRuntime: options.plugins ? createStub<Runtime>(options.plugins) : undefined,
    agentManager: createStub<SessionOptions["agentManager"]>({
      listAgents: () => [],
      listProviderSubagentActivity: async () => [],
    } satisfies Partial<SessionOptions["agentManager"]>),
    archiveHeads: createStub<NonNullable<SessionOptions["archiveHeads"]>>({}),
    agentStorage: createStub<SessionOptions["agentStorage"]>({}),
    agentMessages: createStub<SessionOptions["agentMessages"]>({
      onChange: () => () => {},
    } satisfies Pick<SessionOptions["agentMessages"], "onChange">),
    messageReceipts: createStub<SessionOptions["messageReceipts"]>({}),
    creationService: createStub<SessionOptions["creationService"]>({}),
    downloadTokenStore: createStub<SessionOptions["downloadTokenStore"]>({}),
    pushNotifications: createStub<SessionOptions["pushNotifications"]>({}),
    scheduleService: createStub<SessionOptions["scheduleService"]>({}),
    checkoutDiffManager: createStub<SessionOptions["checkoutDiffManager"]>({}),
    workspaceGitService: createStub<SessionOptions["workspaceGitService"]>({}),
    workspaceAutoName: createStub<SessionOptions["workspaceAutoName"]>({}),
    daemonConfigStore: createStub<ConfigStore>({
      get: () => MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } }),
      ...options.config,
    } satisfies Partial<ConfigStore>),
    providerSnapshotManager: createStub<SessionOptions["providerSnapshotManager"]>({}),
    projectIconStore: createStub<SessionOptions["projectIconStore"]>({}),
    projectRegistry: createStub<SessionOptions["projectRegistry"]>({}),
    workspaceFileObserver: createStub<SessionOptions["workspaceFileObserver"]>({}),
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    workspaceRegistry:
      options.scripts?.workspaceRegistry ?? createStub<SessionOptions["workspaceRegistry"]>({}),
    projectConfigStore:
      options.scripts?.projectConfigStore ?? createStub<SessionOptions["projectConfigStore"]>({}),
    terminalManager: options.scripts?.terminalManager ?? null,
    tunnelManager: options.scripts?.tunnelManager,
    scriptRuntimeStore: options.scripts?.scriptRuntimeStore,
    publishScriptStatusUpdate: options.scripts?.publishScriptStatusUpdate,
    stt: null,
    tts: null,
  });
  onTestFinished(() => session.cleanup());
  function connect(name: string) {
    const source = { name };
    session.updateClientCapabilities({ [CLIENT_CAPS.ownedSubscriptions]: true }, source);
    return source;
  }
  const source = connect("primary");
  async function call(msg: SessionInboundMessage) {
    await session.handleMessage(msg, source);
    expect(frames).toHaveLength(1);
    const [response] = frames.splice(0);
    if (!response) throw new Error(`No response for ${msg.type}`);
    expect(response.source).toBe(source);
    return response.message;
  }
  return { session, frames, source, connect, call };
}

function failed(requestType: string, requestId: string, detail: string) {
  return {
    type: "rpc_error",
    payload: { requestType, requestId, code: "handler_error", error: `Request failed: ${detail}` },
  };
}

test("daemon config preserves required plugin identity on rejected edits but accepts a sibling change", async () => {
  const required = {
    source: "directory",
    path: plugin.path,
    enabled: true,
    required: true,
  } satisfies NonNullable<ReturnType<ConfigStore["get"]>["plugins"]>[string];
  const initial = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    plugins: { reader: required },
  });
  let saved = initial;
  const patch = vi.fn<ConfigStore["patch"]>(async (change) => {
    const diff = typeof change === "function" ? change(saved) : change;
    saved = MutableDaemonConfigSchema.parse({ ...saved, ...diff });
    return saved;
  });
  const { call } = fixture({ config: { get: () => saved, patch } });
  const type = "set_daemon_config_request";
  const flag =
    'Cannot change required flag for plugin "reader" via daemon config patch; use plugin.set_required instead';
  const identity =
    'Cannot modify required plugin "reader" via daemon config patch; use the plugin management commands instead';
  expect(await call({ type, requestId: "drop", config: { plugins: {} } })).toEqual(
    failed(type, "drop", flag),
  );
  expect(
    await call({
      type,
      requestId: "redirect",
      config: { plugins: { reader: { ...required, path: "/virtual/other" } } },
    }),
  ).toEqual(failed(type, "redirect", identity));
  expect(
    await call({
      type,
      requestId: "disable",
      config: { plugins: { reader: { ...required, enabled: false } } },
    }),
  ).toEqual(failed(type, "disable", identity));
  expect(saved).toEqual(initial);
  const plugins = {
    reader: required,
    other: { ...required, required: false, path: "/virtual/other" },
  };
  expect(await call({ type, requestId: "sibling", config: { plugins } })).toEqual({
    type: "set_daemon_config_response",
    payload: { requestId: "sibling", config: { ...initial, plugins } },
  });
  expect(await call({ type: "get_daemon_config_request", requestId: "read" })).toEqual({
    type: "get_daemon_config_response",
    payload: { requestId: "read", config: { ...initial, plugins } },
  });
  expect(patch).toHaveBeenCalledTimes(4);
});

test("a daemon reload failure does not swallow the applied, restart and override paths on retry", async () => {
  const result = {
    appliedPaths: ["daemon.tools.enabled"],
    restartRequiredPaths: ["daemon.listen"],
    overrideControlledPaths: ["daemon.relay.enabled"],
  };
  const reload = vi
    .fn<ConfigStore["reload"]>()
    .mockRejectedValueOnce(new Error("settings parse failed"))
    .mockResolvedValueOnce(result);
  const { call } = fixture({ config: { reload } });
  const type = "daemon.config.reload.request";
  expect(await call({ type, requestId: "parse" })).toEqual({
    type: "rpc_error",
    payload: {
      requestId: "parse",
      requestType: type,
      code: "handler_error",
      error: "settings parse failed",
    },
  });
  expect(await call({ type, requestId: "reload" })).toEqual({
    type: "daemon.config.reload.response",
    payload: { requestId: "reload", ...result },
  });
  expect(reload).toHaveBeenCalledTimes(2);
});

test("plugin actions correlate out-of-order results and permit retry after a rejected removal", async () => {
  let finish: (value: PluginListItem) => void = () => {
    throw new Error("Reload not started");
  };
  const delayed = new Promise<PluginListItem>((resolve) => {
    finish = resolve;
  });
  const reloadPlugin = vi.fn<Runtime["reloadPlugin"]>(() => delayed);
  const disablePlugin = vi.fn<Runtime["disablePlugin"]>(async (pluginId) => ({
    ...plugin,
    id: pluginId,
    enabled: false,
    status: "disabled",
  }));
  const enablePlugin = vi.fn<Runtime["enablePlugin"]>(async () => plugin);
  const setPluginRequired = vi.fn<NonNullable<Runtime["setPluginRequired"]>>(
    async (pluginId, required) => ({ ...plugin, id: pluginId, required }),
  );
  const removePlugin = vi
    .fn<Runtime["removePlugin"]>()
    .mockRejectedValueOnce(new Error("required by dashboard"))
    .mockResolvedValueOnce(undefined);
  const { session, frames, source, connect, call } = fixture({
    plugins: { reloadPlugin, disablePlugin, enablePlugin, setPluginRequired, removePlugin },
  });
  const other = connect("second");
  const pending = session.handleMessage(
    { type: "plugin.reload.request", pluginId: id, requestId: "same" },
    source,
  );
  await session.handleMessage(
    { type: "plugin.disable.request", pluginId: "sibling", requestId: "same" },
    other,
  );
  expect(frames.splice(0)).toEqual([
    {
      source: other,
      message: {
        type: "plugin.disable.response",
        payload: {
          requestId: "same",
          plugin: { ...plugin, id: "sibling", enabled: false, status: "disabled" },
        },
      },
    },
  ]);
  finish(plugin);
  await pending;
  expect(frames.splice(0)).toEqual([
    { source, message: { type: "plugin.reload.response", payload: { requestId: "same", plugin } } },
  ]);
  expect(await call({ type: "plugin.enable.request", pluginId: id, requestId: "enable" })).toEqual({
    type: "plugin.enable.response",
    payload: { requestId: "enable", plugin },
  });
  expect(await call({ type: "plugin.remove.request", pluginId: id, requestId: "blocked" })).toEqual(
    failed("plugin.remove.request", "blocked", "required by dashboard"),
  );
  expect(
    await call({
      type: "plugin.set_required.request",
      pluginId: id,
      required: false,
      requestId: "release",
    }),
  ).toEqual({
    type: "plugin.set_required.response",
    payload: { requestId: "release", plugin: { ...plugin, required: false } },
  });
  expect(await call({ type: "plugin.remove.request", pluginId: id, requestId: "remove" })).toEqual({
    type: "plugin.remove.response",
    payload: { requestId: "remove" },
  });
  expect(reloadPlugin.mock.calls).toEqual([[id]]);
  expect(enablePlugin.mock.calls).toEqual([[id]]);
  expect(disablePlugin.mock.calls).toEqual([["sibling"]]);
  expect(setPluginRequired.mock.calls).toEqual([[id, false]]);
  expect(removePlugin.mock.calls).toEqual([[id], [id]]);
});

test("legacy relative source paths are validated before install, while directory inspection and installation stay separate", async () => {
  const installSource = vi.fn<Runtime["installSource"]>(async () => plugin);
  const inspectDirectory = vi.fn<Runtime["inspectDirectory"]>(async () => ({ id }));
  const installDirectory = vi.fn<Runtime["installDirectory"]>(async () => ({
    ...plugin,
    source: "directory",
  }));
  const { call } = fixture({ plugins: { installSource, inspectDirectory, installDirectory } });
  const type = "plugin.source.install.request";
  expect(
    await call({ type, requestId: "escape", source: remote, pluginPath: "../reader" }),
  ).toEqual(
    failed(type, "escape", "Plugin path must be a portable path relative to the repository"),
  );
  expect(installSource).not.toHaveBeenCalled();
  expect(
    await call({
      type,
      requestId: "git",
      source: remote,
      pluginPath: "plugins/reader",
      id,
      ref: "v2",
    }),
  ).toEqual({ type: "plugin.source.install.response", payload: { requestId: "git", plugin } });
  expect(installSource.mock.calls).toEqual([
    [{ source: `${remote}:plugins/reader`, id, ref: "v2" }],
  ]);
  expect(
    await call({
      type: "plugin.directory.inspect.request",
      requestId: "inspect",
      path: plugin.path,
    }),
  ).toEqual({ type: "plugin.directory.inspect.response", payload: { requestId: "inspect", id } });
  expect(installDirectory).not.toHaveBeenCalled();
  expect(
    await call({
      type: "plugin.directory.install.request",
      requestId: "directory",
      path: plugin.path,
      id,
    }),
  ).toEqual({
    type: "plugin.directory.install.response",
    payload: { requestId: "directory", plugin: { ...plugin, source: "directory" } },
  });
  expect(inspectDirectory.mock.calls).toEqual([[plugin.path]]);
  expect(installDirectory.mock.calls).toEqual([[{ path: plugin.path, id }]]);
});

test("managed update passes the reviewed revision unchanged and separates per-plugin conflicts from RPC errors", async () => {
  const status: PluginSourceStatusItem = {
    id,
    source: "git",
    path: plugin.path,
    remote,
    currentCommit: revision,
    latestCommit: nextRevision,
    commitsBehind: 2,
    updateAvailable: true,
  };
  const proposal: PluginUpdateProposal = {
    id,
    expected: {
      identity: { kind: "git", remote, pluginPath: "plugins/reader" },
      installationRoot: plugin.path,
      revision,
    },
    target: { kind: "git", commit: nextRevision },
  };
  const preview: PluginUpdatePreview = {
    id,
    outcome: "update",
    proposal,
    links: [`${remote}/compare`],
  };
  const statusSources = vi.fn<Runtime["statusSources"]>(async () => [status]);
  const previewUpdates = vi.fn<Runtime["previewUpdates"]>(async () => [preview]);
  const applyUpdates = vi
    .fn<Runtime["applyUpdates"]>()
    .mockResolvedValueOnce([{ id, outcome: "error", error: "revision changed" }])
    .mockResolvedValueOnce([
      { id, outcome: "updated", plugin: { ...plugin, commit: nextRevision } },
    ]);
  const change = {
    id,
    previousCommit: revision,
    currentCommit: nextRevision,
    commits: 2,
    updated: true,
  };
  const updateSources = vi.fn<Runtime["updateSources"]>(async () => [change]);
  const { call } = fixture({
    plugins: { statusSources, previewUpdates, applyUpdates, updateSources },
  });
  expect(
    await call({ type: "plugin.source.status.request", requestId: "current", pluginId: id }),
  ).toEqual({
    type: "plugin.source.status.response",
    payload: { requestId: "current", plugins: [status] },
  });
  const target = { kind: "git", ref: "release" } satisfies Parameters<
    Runtime["previewUpdates"]
  >[0]["target"];
  const result = await call({
    type: "plugin.source.update.preview.request",
    requestId: "preview",
    target,
    pluginId: id,
  });
  expect(result).toEqual({
    type: "plugin.source.update.preview.response",
    payload: { requestId: "preview", plugins: [preview] },
  });
  if (
    result.type !== "plugin.source.update.preview.response" ||
    !result.payload.plugins[0]?.proposal
  )
    throw new Error("Missing update proposal");
  const proposals = [result.payload.plugins[0].proposal];
  const type = "plugin.source.update.apply.request";
  expect(await call({ type, requestId: "conflict", proposals })).toEqual({
    type: "plugin.source.update.apply.response",
    payload: {
      requestId: "conflict",
      plugins: [{ id, outcome: "error", error: "revision changed" }],
    },
  });
  expect(await call({ type, requestId: "apply", proposals })).toEqual({
    type: "plugin.source.update.apply.response",
    payload: {
      requestId: "apply",
      plugins: [{ id, outcome: "updated", plugin: { ...plugin, commit: nextRevision } }],
    },
  });
  expect(
    await call({ type: "plugin.source.update.request", requestId: "legacy", pluginId: id }),
  ).toEqual({
    type: "plugin.source.update.response",
    payload: { requestId: "legacy", plugins: [change] },
  });
  expect(statusSources.mock.calls).toEqual([[id]]);
  expect(previewUpdates.mock.calls).toEqual([[{ pluginId: id, target }]]);
  expect(applyUpdates.mock.calls).toEqual([[[proposal]], [[proposal]]]);
  expect(updateSources.mock.calls).toEqual([[id]]);
});

test("registry retries a failed detail lookup and catalog caching is scoped by both plugin ID and hash", async () => {
  const listing: PublishedPlugin = {
    id: "team/reader",
    name: "Reader",
    description: "Read documents",
    categories: ["tools"],
    author: { github: "team" },
    repository: { url: remote },
    artifact: { kind: "git", remote, commit: revision },
    media: [],
    submittedAt: instant,
    reviewedAt: instant,
    updatedAt: instant,
    publishedAt: instant,
  };
  const index: PluginRegistryIndex = {
    schemaVersion: 1,
    registry: { name: "Local", url: "https://registry.invalid" },
    categories: [{ slug: "tools", label: "Tools" }],
    plugins: [listing],
    featured: [listing.id],
    generatedAt: instant,
  };
  const detail = { ...listing, readme: "# Reader" };
  const getRegistryPlugin = vi
    .fn<Runtime["getRegistryPlugin"]>()
    .mockRejectedValueOnce(new Error("index pending"))
    .mockResolvedValueOnce(detail);
  const bundles = [
    { id, clientBundle: "reader-code", clientBundleHash: "v1" },
    { id: "editor", clientBundle: "editor-code", clientBundleHash: "v1" },
    { id: "legacy", clientBundle: "legacy-code" },
  ];
  const { call } = fixture({
    plugins: { listRegistry: async () => index, getRegistryPlugin, catalog: () => bundles },
  });
  expect(await call({ type: "plugin.registry.list.request", requestId: "list" })).toEqual({
    type: "plugin.registry.list.response",
    payload: { requestId: "list", index },
  });
  const type = "plugin.registry.get.request";
  expect(await call({ type, id: listing.id, requestId: "stale" })).toEqual(
    failed(type, "stale", "index pending"),
  );
  expect(await call({ type, id: listing.id, requestId: "detail" })).toEqual({
    type: "plugin.registry.get.response",
    payload: { requestId: "detail", plugin: detail },
  });
  expect(getRegistryPlugin.mock.calls).toEqual([[listing.id], [listing.id]]);
  expect(
    await call({
      type: "plugin.catalog.get.request",
      requestId: "warm",
      cachedClientBundles: [
        { id, clientBundleHash: "v1" },
        { id: "editor", clientBundleHash: "old" },
      ],
    }),
  ).toStrictEqual({
    type: "plugin.catalog.get.response",
    payload: {
      requestId: "warm",
      plugins: [{ id, clientBundleHash: "v1" }, bundles[1], bundles[2]],
    },
  });
  expect(await call({ type: "plugin.catalog.get.request", requestId: "cold" })).toEqual({
    type: "plugin.catalog.get.response",
    payload: { requestId: "cold", plugins: bundles },
  });
});

test("settings and catalog observers share one producer but route and release independently", async () => {
  const settings = new Set<(pluginId: string, settingsId: string) => void>();
  const catalog = new Set<(pluginId: string) => void>();
  const releaseSettings = vi.fn<() => void>();
  const releaseCatalog = vi.fn<() => void>();
  const { session, connect, source, frames } = fixture({
    plugins: {
      subscribe(listener) {
        catalog.add(listener);
        return () => {
          catalog.delete(listener);
          releaseCatalog();
        };
      },
      subscribeSettings(listener) {
        settings.add(listener);
        return () => {
          settings.delete(listener);
          releaseSettings();
        };
      },
    },
  });
  const other = connect("catalog");
  async function observe(
    window: object,
    event: "status.plugin_catalog_changed" | "status.plugin_settings_changed",
  ) {
    await session.handleMessage(
      { type: "session.events.set_subscription.request", requestId: event, events: [event] },
      window,
    );
    const [frame] = frames.splice(0);
    if (
      frame?.message.type !== "session.events.set_subscription.response" ||
      !frame.message.payload.subscriptionId
    )
      throw new Error(`Missing subscription acknowledgement for ${event}`);
    expect(frame.source).toBe(window);
    expect(frame.message.payload.requestId).toBe(event);
    return frame.message.payload.subscriptionId;
  }
  const settingsId = await observe(source, "status.plugin_settings_changed");
  const catalogId = await observe(other, "status.plugin_catalog_changed");
  expect(settings.size).toBe(1);
  expect(catalog.size).toBe(1);
  for (const send of settings) send(id, "theme");
  for (const send of catalog) send(id);
  expect(frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "status",
        payload: {
          status: "plugin_settings_changed",
          pluginId: id,
          settingsId: "theme",
          subscriptionId: settingsId,
        },
      },
    },
    {
      source: other,
      message: {
        type: "status",
        payload: { status: "plugin_catalog_changed", pluginId: id, subscriptionId: catalogId },
      },
    },
  ]);
  await session.handleMessage(
    { type: "subscription.release.request", requestId: "one", subscriptionId: settingsId },
    source,
  );
  for (const send of settings) send(id, "layout");
  for (const send of catalog) send("sibling");
  expect(frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "subscription.release.response",
        payload: { requestId: "one", subscriptionId: settingsId },
      },
    },
    {
      source: other,
      message: {
        type: "status",
        payload: {
          status: "plugin_catalog_changed",
          pluginId: "sibling",
          subscriptionId: catalogId,
        },
      },
    },
  ]);
  expect(releaseCatalog).not.toHaveBeenCalled();
  await session.handleMessage(
    { type: "subscription.release.request", requestId: "two", subscriptionId: catalogId },
    other,
  );
  expect(settings.size).toBe(0);
  expect(catalog.size).toBe(0);
  expect(releaseSettings).toHaveBeenCalledTimes(1);
  expect(releaseCatalog).toHaveBeenCalledTimes(1);
  expect(session.delivery.registrationCount).toBe(0);
});

test("losing daemon management revokes both RPC streams and restoring permissions never revives an old stream", async () => {
  const channels = [
    new BufferedPluginSubscription(),
    new BufferedPluginSubscription(),
    new BufferedPluginSubscription(),
  ];
  const released: string[] = [];
  let index = 0;
  const { session, source, connect, frames } = fixture({
    plugins: {
      subscribePluginRpc(pluginId, method) {
        const channel = channels[index++];
        return {
          ready: Promise.resolve(),
          attach: (sink) => channel.attach(sink),
          release() {
            released.push(`${pluginId}:${method}`);
            channel.released();
          },
        };
      },
    },
  });
  const other = connect("inspector");
  const subscribe = (method: string, window: object) =>
    session.handleMessage(
      {
        type: "plugin.rpc.subscribe.request",
        requestId: method,
        pluginId: id,
        method,
        input: { page: 1 },
      },
      window,
    );
  await subscribe("read", source);
  await subscribe("inspect", other);
  expect(session.delivery.registrationCount).toBe(2);
  expect(frames.splice(0).map((frame) => frame.message.type)).toEqual([
    "plugin.rpc.subscribe.response",
    "plugin.rpc.subscribe.response",
  ]);
  session.setPermissions(["daemon.read"]);
  await subscribe("denied", other);
  expect(frames.splice(0)).toEqual([
    {
      source: other,
      message: {
        type: "rpc_error",
        payload: {
          requestId: "denied",
          requestType: "plugin.rpc.subscribe.request",
          code: "access_denied",
          error: "Session is not authorized for plugin.rpc.subscribe.request",
        },
      },
    },
  ]);
  expect(session.delivery.registrationCount).toBe(0);
  expect(released).toEqual(["reader:read", "reader:inspect"]);
  session.setPermissions(OWNER_PERMISSIONS);
  await subscribe("renewed", source);
  const [subscriptionId] = session.delivery.subscriptionIds(source, "plugin-rpc");
  if (!subscriptionId) throw new Error("Missing renewed subscription");
  channels[0].event("stale");
  channels[1].event("late");
  channels[2].event({ page: 2 });
  expect(frames.splice(0)).toEqual([
    {
      source,
      message: {
        type: "plugin.rpc.subscribe.response",
        payload: { requestId: "renewed", subscriptionId },
      },
    },
    {
      source,
      message: { type: "plugin.rpc.event", payload: { subscriptionId, event: { page: 2 } } },
    },
  ]);
  await session.handleMessage(
    { type: "subscription.release.request", requestId: "done", subscriptionId },
    source,
  );
  expect(released).toEqual(["reader:read", "reader:inspect", "reader:renewed"]);
});

const workspaceId = "project-window";
const scriptName = "preview";
const key = { workspaceId, scriptName };
const exposureId = `service:${workspaceId}:${scriptName}`;
const providerId = "offline";
const workspace = createPersistedWorkspaceRecord({
  workspaceId,
  projectId: "project",
  cwd: "/virtual/atlas",
  kind: "directory",
  displayName: "Atlas",
  branch: "feature/review",
  createdAt: instant,
  updatedAt: instant,
});
const running = {
  ...key,
  type: "service",
  lifecycle: "running",
  terminalId: "term-preview",
  port: 4310,
  exitCode: null,
} satisfies Parameters<WorkspaceScriptRuntimeStore["set"]>[0];
const payload = {
  scriptName,
  type: "service",
  hostname: scriptName,
  port: 4310,
  localProxyUrl: null,
  publicProxyUrl: null,
  proxyUrl: null,
  tunnel: null,
  lifecycle: "running",
  health: null,
  exitCode: null,
  terminalId: "term-preview",
};

function scriptsFixture() {
  type Terminals = NonNullable<SessionOptions["terminalManager"]>;
  type Tunnels = NonNullable<SessionOptions["tunnelManager"]>;
  const scriptRuntimeStore = new WorkspaceScriptRuntimeStore();
  const readForProjection = vi
    .fn<SessionOptions["projectConfigStore"]["readForProjection"]>()
    .mockResolvedValue({
      ok: true,
      config: { scripts: { preview: { type: "service", command: "preview", port: 4300 } } },
    });
  const getTerminal = vi.fn<Terminals["getTerminal"]>(() =>
    createStub<NonNullable<ReturnType<Terminals["getTerminal"]>>>({ id: running.terminalId }),
  );
  const killTerminalAndWait = vi.fn<Terminals["killTerminalAndWait"]>(async () => {
    scriptRuntimeStore.set({ ...running, lifecycle: "stopped", exitCode: 0 });
  });
  const terminalManager = createStub<Terminals>({
    getTerminal,
    killTerminalAndWait,
  } satisfies Partial<Terminals>);
  const workspaceRegistry = createStub<SessionOptions["workspaceRegistry"]>({
    get: async (target) => (target === workspaceId ? workspace : null),
  } satisfies Pick<SessionOptions["workspaceRegistry"], "get">);
  let exposure: TunnelExposure | null = null;
  const expose = vi.fn<Tunnels["expose"]>(async (input) => {
    const ready: TunnelExposure = {
      id: input.id ?? "missing",
      providerId: input.providerId,
      target: { host: input.host, port: input.port },
      state: "ready",
      url: "https://preview.invalid",
      stability: "ephemeral",
      detail: null,
      error: null,
      createdAt: instant,
      updatedAt: instant,
    };
    exposure = ready;
    return ready;
  });
  const close = vi.fn<Tunnels["close"]>(async (target) => {
    if (target !== exposure?.id) return false;
    exposure = null;
    return true;
  });
  const tunnelManager = createStub<Tunnels>({
    expose,
    close,
    getExposure: (target) => (exposure?.id === target ? exposure : null),
  } satisfies Partial<Tunnels>);
  const publishScriptStatusUpdate =
    vi.fn<NonNullable<SessionOptions["publishScriptStatusUpdate"]>>();
  const projectConfigStore = createStub<SessionOptions["projectConfigStore"]>({
    readForProjection,
  });
  resolveHost.mockReset().mockResolvedValue("::1");
  const h = fixture({
    scripts: {
      terminalManager,
      scriptRuntimeStore,
      workspaceRegistry,
      projectConfigStore,
      tunnelManager,
      publishScriptStatusUpdate,
    },
  });
  return {
    ...h,
    scriptRuntimeStore,
    readForProjection,
    getTerminal,
    killTerminalAndWait,
    expose,
    close,
    publishScriptStatusUpdate,
  };
}

test("script listing recovers from projection failure and uses only this workspace's active runtime port", async () => {
  const { call, scriptRuntimeStore, readForProjection } = scriptsFixture();
  const type = "workspace.script.list.request";
  scriptRuntimeStore.set({ ...running, workspaceId: "other", port: 9999 });
  readForProjection.mockRejectedValueOnce(new Error("project config busy"));
  expect(await call({ type, workspaceId, requestId: "busy" })).toEqual({
    type: "workspace.script.list.response",
    payload: { workspaceId, requestId: "busy", scripts: [], error: "project config busy" },
  });
  expect(await call({ type, workspaceId, requestId: "idle" })).toEqual({
    type: "workspace.script.list.response",
    payload: {
      workspaceId,
      requestId: "idle",
      scripts: [{ ...payload, port: 4300, lifecycle: "stopped", terminalId: null }],
      error: null,
    },
  });
  scriptRuntimeStore.set(running);
  expect(await call({ type, workspaceId, requestId: "live" })).toEqual({
    type: "workspace.script.list.response",
    payload: { workspaceId, requestId: "live", scripts: [payload], error: null },
  });
  expect(readForProjection.mock.calls).toEqual([[workspace.cwd], [workspace.cwd], [workspace.cwd]]);
});

test("a failed service probe never opens a tunnel; retry and close publish the effective service URL", async () => {
  const h = scriptsFixture();
  h.scriptRuntimeStore.set(running);
  resolveHost.mockRejectedValueOnce(new Error("not ready"));
  const type = "workspace.script.tunnel.open.request";
  expect(await h.call({ type, ...key, providerId, requestId: "early" })).toEqual({
    type: "workspace.script.tunnel.open.response",
    payload: {
      ...key,
      requestId: "early",
      script: null,
      error: "Service 'preview' is not accepting connections on port 4310",
    },
  });
  expect(h.expose).not.toHaveBeenCalled();
  const url = "https://preview.invalid";
  const active = {
    ...payload,
    publicProxyUrl: url,
    proxyUrl: url,
    tunnel: {
      exposureId,
      providerId,
      state: "ready",
      url,
      stability: "ephemeral",
      detail: null,
      error: null,
    },
  };
  expect(await h.call({ type, ...key, providerId, requestId: "ready" })).toEqual({
    type: "workspace.script.tunnel.open.response",
    payload: { ...key, requestId: "ready", script: active, error: null },
  });
  expect(resolveHost.mock.calls).toEqual([[4310], [4310]]);
  expect(h.expose.mock.calls).toEqual([
    [
      {
        id: exposureId,
        providerId,
        host: "::1",
        port: 4310,
        label: "preview",
        slug: "preview--feature-review--atlas",
      },
    ],
  ]);
  const stopType = "workspace.script.tunnel.close.request";
  h.close.mockRejectedValueOnce(new Error("close rejected"));
  expect(await h.call({ type: stopType, ...key, requestId: "stuck" })).toEqual({
    type: "workspace.script.tunnel.close.response",
    payload: { ...key, requestId: "stuck", script: null, error: "close rejected" },
  });
  expect(await h.call({ type: stopType, ...key, requestId: "closed" })).toEqual({
    type: "workspace.script.tunnel.close.response",
    payload: { ...key, requestId: "closed", script: payload, error: null },
  });
  expect(h.close.mock.calls).toEqual([[exposureId], [exposureId]]);
  expect(h.publishScriptStatusUpdate.mock.calls).toEqual([
    [{ type: "script_status_update", payload: { workspaceId, scripts: [active] } }],
    [{ type: "script_status_update", payload: { workspaceId, scripts: [payload] } }],
  ]);
});

test("stop rejects a missing terminal, then closes the service exposure before killing only the selected script", async () => {
  const h = scriptsFixture();
  const type = "workspace.script.stop.request";
  h.scriptRuntimeStore.set(running);
  h.getTerminal.mockReturnValueOnce(undefined);
  expect(await h.call({ type, ...key, requestId: "orphan" })).toEqual({
    type: "workspace.script.stop.response",
    payload: {
      ...key,
      requestId: "orphan",
      script: null,
      error: "Terminal for script 'preview' is no longer available",
    },
  });
  expect(h.close).not.toHaveBeenCalled();
  expect(h.killTerminalAndWait).not.toHaveBeenCalled();
  expect(await h.call({ type, ...key, requestId: "stop" })).toEqual({
    type: "workspace.script.stop.response",
    payload: {
      ...key,
      requestId: "stop",
      script: { ...payload, lifecycle: "stopped", exitCode: 0, port: 4300 },
      error: null,
    },
  });
  expect(h.close).toHaveBeenCalledBefore(h.killTerminalAndWait);
  expect(h.close.mock.calls).toEqual([[exposureId]]);
  expect(h.killTerminalAndWait.mock.calls).toEqual([[running.terminalId]]);
  expect(await h.call({ type, ...key, requestId: "again" })).toEqual({
    type: "workspace.script.stop.response",
    payload: { ...key, requestId: "again", script: null, error: "Script 'preview' is not running" },
  });
});
