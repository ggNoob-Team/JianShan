import path from "node:path";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { expect, test, vi } from "vitest";
import { arch, platform } from "node:os";
import type { LocalJobSnapshot, WorkspaceScriptPayload } from "@getpaseo/protocol/messages";
import type { TerminalSession } from "../../../terminal/terminal.js";
import type { TerminalManager } from "../../../terminal/terminal-manager.js";
import type { LocalJobService } from "../../local-jobs/local-job-service.js";
import { createPersistedWorkspaceRecord } from "../../workspace-registry.js";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { HostDirectory, HostSummary } from "@getpaseo/protocol/hosts";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createTestProjectConfigStore } from "../../../test-utils/project-config-store.js";
import { AgentManager } from "../agent-manager.js";
import { AgentStorage } from "../agent-storage.js";
import { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import {
  createPaseoAgentToolManifest,
  createPaseoToolCatalog,
  type PaseoToolHostDependencies,
} from "./paseo-tools.js";
import type { ToolHosts } from "../host-operations/index.js";
import { PaseoToolInputError } from "./types.js";

const remoteHost: HostSummary = {
  registrationId: "host-remote-registration",
  serverId: "srv-remote",
  label: "Remote build host",
  source: { id: "client:remote-client", key: "remote-client" },
  metadata: { autoRegistered: "local" },
  enabled: true,
  status: "online",
  targetDescription: "relay://relay.example/host-remote-registration",
  lastOnlineAt: null,
  nextRetryAt: null,
  error: null,
  remark: "Build box",
};

const hostDirectory: HostDirectory = {
  self: { serverId: "srv-local", label: "Local daemon" },
  hosts: [remoteHost],
};

function createHosts(): ToolHosts {
  return {
    directory: async () => hostDirectory,
    sharedDevices: async () => [],
    use<T>(_serverId: string, _action: (client: DaemonClient) => Promise<T>): Promise<T> {
      throw new Error("Unexpected remote daemon route in offline lane tests");
    },
  };
}

async function withCatalog(
  run: (
    catalog: ReturnType<typeof createPaseoToolCatalog>,
    options: PaseoToolHostDependencies,
  ) => Promise<void>,
): Promise<void> {
  const root = await createTempDir("paseo-tools-lane-a70d-");
  const logger = createTestLogger();
  const agentManager = new AgentManager({ logger });
  const agentStorage = new AgentStorage(path.join(root, "agents"), logger);
  const providerSnapshotManager = new ProviderSnapshotManager({ logger });
  const workspaceRegistry = {
    get: async (_workspaceId: string) => null,
    listActive: async () => [],
    update: async () => null,
    upsert: async () => undefined,
  };
  const options: PaseoToolHostDependencies = {
    projectConfigStore: createTestProjectConfigStore(),
    agentManager,
    agentStorage,
    providerSnapshotManager,
    workspaceRegistry,
    hosts: createHosts,
    serverId: "srv-local",
    logger,
  };
  try {
    await run(createPaseoToolCatalog(options), options);
  } finally {
    await providerSnapshotManager.shutdown();
    await removeTempDir(root);
  }
}

test("Paseo catalog distributes scope-specific tools and normalizes an injected host directory", async () => {
  await withCatalog(async (catalog, options) => {
    expect(catalog.tools.has("list_hosts")).toBe(true);
    expect(catalog.tools.has("device_info")).toBe(false);
    expect(catalog.tools.has("device_exec")).toBe(false);
    expect(catalog.tools.has("send_file_to_agent")).toBe(false);

    const agentManifest = createPaseoAgentToolManifest(options);
    expect(agentManifest.tools.has("send_file_to_agent")).toBe(true);
    expect(agentManifest.tools.has("list_hosts")).toBe(true);

    await expect(catalog.executeTool("list_hosts", {})).resolves.toEqual({
      content: [],
      structuredContent: hostDirectory,
    });
  });
});

test("Paseo catalog returns normalized empty responses from profile, agent, and permission listings", async () => {
  await withCatalog(async (catalog) => {
    await expect(catalog.executeTool("list_profiles", {})).resolves.toEqual({
      content: [],
      structuredContent: { profiles: [] },
    });
    await expect(catalog.executeTool("list_agents", { limit: 1 })).resolves.toEqual({
      content: [],
      structuredContent: { agents: [], hasMore: false, serverId: "srv-local", totalCount: 0 },
    });
    await expect(catalog.executeTool("list_pending_permissions", {})).resolves.toEqual({
      content: [],
      structuredContent: { permissions: [] },
    });
  });
});

test("Paseo catalog rejects unknown tools and handler failures with actionable errors", async () => {
  await withCatalog(async (catalog) => {
    await expect(catalog.executeTool("not_a_paseo_tool", {})).rejects.toThrow(
      "Paseo tool not found: not_a_paseo_tool",
    );
    await expect(
      catalog.executeTool("get_agent_status", { agentId: "missing-agent" }),
    ).resolves.toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            serverId: "srv-local",
            error: "Agent missing-agent not found",
          }),
        },
      ],
      structuredContent: {
        serverId: "srv-local",
        error: "Agent missing-agent not found",
      },
    });
    await expect(
      catalog.executeTool("run_schedule_once", { id: "missing-schedule" }),
    ).rejects.toThrow("Schedule service is not configured");
    await expect(catalog.executeTool("list_agents", { limit: 201 })).rejects.toThrow(
      PaseoToolInputError,
    );
    await expect(
      catalog.executeTool("create_schedule", {
        prompt: "Run later",
        provider: "codex/gpt-5.4",
        cron: "0 0 * * *",
        expiresIn: "not-a-duration",
      }),
    ).rejects.toThrow(/expiresIn|duration/i);
  });
});

function unexpectedPort(): never {
  throw new Error("Unexpected terminal operation");
}

function terminalFixture() {
  const send = vi.fn<TerminalSession["send"]>();
  const sessions = new Map<string, TerminalSession>();
  const createTerminal = vi.fn<TerminalManager["createTerminal"]>(
    async ({ name, cwd, workspaceId }) => {
      const id = `terminal-${sessions.size + 1}`;
      const session: TerminalSession = {
        id,
        cwd,
        workspaceId,
        name: name ?? "Untitled",
        send,
        getReplayPreamble: () => "\x1b[?1h",
        kill() {
          sessions.delete(id);
        },
        subscribe: unexpectedPort,
        onExit: unexpectedPort,
        onCommandFinished: unexpectedPort,
        onTitleChange: unexpectedPort,
        onActivityChange: unexpectedPort,
        getSize: unexpectedPort,
        hasOutput: unexpectedPort,
        getTitle: unexpectedPort,
        getActivity: unexpectedPort,
        setActivity: unexpectedPort,
        clearActivityAttention: unexpectedPort,
        getExitInfo: unexpectedPort,
        killAndWait: unexpectedPort,
      };
      sessions.set(id, session);
      return session;
    },
  );
  const captureTerminal = vi.fn<TerminalManager["captureTerminal"]>();
  const manager: TerminalManager = {
    createTerminal,
    captureTerminal,
    getTerminal: (id) => sessions.get(id),
    getTerminals: async (cwd) => [...sessions.values()].filter((session) => session.cwd === cwd),
    listDirectories: () => [...new Set([...sessions.values()].map((session) => session.cwd))],
    registerCwdEnv: unexpectedPort,
    validateTerminalActivityToken: unexpectedPort,
    replayTerminal: unexpectedPort,
    setTerminalTitle: unexpectedPort,
    setTerminalActivity: unexpectedPort,
    clearTerminalAttention: unexpectedPort,
    killTerminal: unexpectedPort,
    killTerminalAndWait: unexpectedPort,
    killAll: unexpectedPort,
    subscribeTerminalsChanged: unexpectedPort,
    subscribeTerminalActivity: unexpectedPort,
    subscribeTerminalWorkspaceContributionChanged: unexpectedPort,
  };
  return { manager, createTerminal, captureTerminal, send };
}

test("terminal creation waits for workspace admission, preserves directory boundaries, and returns only public session fields", async () => {
  await withCatalog(async (catalog, options) => {
    const { manager, createTerminal } = terminalFixture();
    const cwd = "/fixtures/one";
    const second = "/fixtures/two";
    await expect(catalog.executeTool("list_terminals", { all: true })).rejects.toThrow(
      "Terminal manager is not configured",
    );
    const withoutMint = createPaseoToolCatalog({ ...options, terminalManager: manager });
    await expect(withoutMint.executeTool("create_terminal", { cwd })).rejects.toThrow(
      "workspaceId is required outside an agent-scoped session",
    );
    const mint = vi
      .fn<NonNullable<PaseoToolHostDependencies["ensureWorkspaceForCreate"]>>()
      .mockRejectedValueOnce(new Error("workspace admission denied"))
      .mockResolvedValueOnce("one")
      .mockResolvedValueOnce("two");
    const tools = createPaseoToolCatalog({
      ...options,
      terminalManager: manager,
      ensureWorkspaceForCreate: mint,
    });
    await expect(tools.executeTool("create_terminal", { cwd: " " })).rejects.toThrow(
      "cwd is required",
    );
    await expect(tools.executeTool("create_terminal", { cwd })).rejects.toThrow(
      "workspace admission denied",
    );
    expect(createTerminal.mock.calls).toEqual([]);
    const firstRow = { cwd, id: "terminal-1", name: "Notes" };
    const secondRow = { cwd: second, id: "terminal-2", name: "Untitled" };
    await expect(
      tools.executeTool("create_terminal", { cwd: ` ${cwd} `, name: "  Notes  " }),
    ).resolves.toEqual({ content: [], structuredContent: firstRow });
    await expect(
      tools.executeTool("create_terminal", { cwd: second, name: "   " }),
    ).resolves.toEqual({ content: [], structuredContent: secondRow });
    expect(mint.mock.calls).toEqual([[cwd], [cwd], [second]]);
    expect(createTerminal.mock.calls).toStrictEqual([
      [{ origin: { source: "agent" }, workspaceId: "one", cwd, name: "Notes" }],
      [{ origin: { source: "agent" }, workspaceId: "two", cwd: second }],
    ]);
    await expect(tools.executeTool("list_terminals", { cwd: second })).resolves.toEqual({
      content: [],
      structuredContent: { terminals: [secondRow] },
    });
    await expect(tools.executeTool("list_terminals", { all: true })).resolves.toEqual({
      content: [],
      structuredContent: { terminals: [firstRow, secondRow] },
    });
    await expect(tools.executeTool("kill_terminal", { terminalId: firstRow.id })).resolves.toEqual({
      content: [],
      structuredContent: { success: true },
    });
    await expect(tools.executeTool("list_terminals", { all: true })).resolves.toEqual({
      content: [],
      structuredContent: { terminals: [secondRow] },
    });
    await expect(tools.executeTool("kill_terminal", { terminalId: firstRow.id })).rejects.toThrow(
      "Terminal terminal-1 not found",
    );
  });
});

test("read permission admits scrollback but not writes; input mode, literal tokens and stale IDs stay scoped to a live terminal", async () => {
  await withCatalog(async (_catalog, options) => {
    const { manager, send, createTerminal, captureTerminal } = terminalFixture();
    const session = await createTerminal({ workspaceId: "notes", cwd: "/fixtures/notes" });
    const target = { terminalId: session.id };
    const reader = createPaseoToolCatalog({
      ...options,
      terminalManager: manager,
      allowedPermissions: new Set(["workspace.read"]),
    });
    const writer = createPaseoToolCatalog({
      ...options,
      terminalManager: manager,
      allowedPermissions: new Set(["workspace.write"]),
    });
    await expect(
      reader.executeTool("send_terminal_keys", { ...target, keys: "Up" }),
    ).rejects.toThrow("Paseo tool not found: send_terminal_keys");
    await expect(writer.executeTool("capture_terminal", target)).rejects.toThrow(
      "Paseo tool not found: capture_terminal",
    );
    expect(send.mock.calls).toEqual([]);
    captureTerminal
      .mockRejectedValueOnce(new Error("capture busy"))
      .mockResolvedValueOnce({ lines: ["header", "row"], totalLines: 5 })
      .mockResolvedValueOnce({ lines: ["\x1b[31mlast\x1b[0m"], totalLines: 5 });
    await expect(reader.executeTool("capture_terminal", target)).rejects.toThrow("capture busy");
    await expect(
      reader.executeTool("capture_terminal", { ...target, scrollback: true, start: 1, end: 1 }),
    ).resolves.toEqual({
      content: [],
      structuredContent: { ...target, lines: ["header", "row"], totalLines: 5 },
    });
    await expect(
      reader.executeTool("capture_terminal", { ...target, start: -1, stripAnsi: false }),
    ).resolves.toEqual({
      content: [],
      structuredContent: { ...target, lines: ["\x1b[31mlast\x1b[0m"], totalLines: 5 },
    });
    expect(captureTerminal.mock.calls).toEqual([
      [session.id, { stripAnsi: true }],
      [session.id, { start: 0, end: 1, stripAnsi: true }],
      [session.id, { start: -1, stripAnsi: false }],
    ]);
    const ok = { content: [], structuredContent: { success: true } };
    await expect(
      writer.executeTool("send_terminal_keys", { ...target, keys: "Up" }),
    ).resolves.toEqual(ok);
    await expect(
      writer.executeTool("send_terminal_keys", { ...target, keys: "Up", literal: true }),
    ).resolves.toEqual(ok);
    await expect(
      writer.executeTool("send_terminal_keys", { ...target, keys: "C-r" }),
    ).resolves.toEqual(ok);
    await expect(writer.executeTool("kill_terminal", target)).resolves.toEqual(ok);
    await expect(reader.executeTool("capture_terminal", target)).rejects.toThrow(
      "Terminal terminal-1 not found",
    );
    await expect(
      writer.executeTool("send_terminal_keys", { ...target, keys: "Up" }),
    ).rejects.toThrow("Terminal terminal-1 not found");
    expect(captureTerminal).toHaveBeenCalledTimes(3);
    expect(send.mock.calls).toEqual([
      [{ type: "input", data: "\x1bOA" }],
      [{ type: "input", data: "Up" }],
      [{ type: "input", data: "\x12" }],
    ]);
  });
});

test("workspace scripts keep the previous lifecycle after launcher refusal and publish health only after a successful retry", async () => {
  await withCatalog(async (catalog, options) => {
    const workspaceId = "synthetic";
    const target = { workspaceId, scriptName: "preview" };
    const stopped: WorkspaceScriptPayload = {
      scriptName: "preview",
      type: "service",
      hostname: "preview.invalid",
      port: null,
      proxyUrl: null,
      lifecycle: "stopped",
      health: null,
      exitCode: null,
      terminalId: null,
    };
    const running: WorkspaceScriptPayload = {
      ...stopped,
      port: 8123,
      lifecycle: "running",
      health: "healthy",
      terminalId: "preview-session",
    };
    let current = stopped;
    const list = vi.fn(async (_id: string) => [current]);
    const launch = vi
      .fn(async (_input: typeof target) => {
        current = running;
        return current;
      })
      .mockRejectedValueOnce(new Error("slot busy"));
    const stop = vi.fn(async (_input: typeof target) => {
      current = { ...stopped, exitCode: 0 };
      return current;
    });
    const tools = createPaseoToolCatalog({ ...options, workspaceScripts: { list, launch, stop } });
    await expect(catalog.executeTool("list_workspace_scripts", { workspaceId })).rejects.toThrow(
      "Workspace script management is not configured",
    );
    await expect(catalog.executeTool("start_workspace_script", target)).rejects.toThrow(
      "Workspace script management is not configured",
    );
    await expect(catalog.executeTool("stop_workspace_script", target)).rejects.toThrow(
      "Workspace script management is not configured",
    );
    await expect(
      tools.executeTool("start_workspace_script", { workspaceId, scriptName: "" }),
    ).rejects.toThrow(PaseoToolInputError);
    await expect(tools.executeTool("start_workspace_script", target)).rejects.toThrow("slot busy");
    await expect(tools.executeTool("list_workspace_scripts", { workspaceId })).resolves.toEqual({
      content: [],
      structuredContent: { scripts: [stopped] },
    });
    await expect(tools.executeTool("start_workspace_script", target)).resolves.toEqual({
      content: [],
      structuredContent: { script: running },
    });
    await expect(tools.executeTool("list_workspace_scripts", { workspaceId })).resolves.toEqual({
      content: [],
      structuredContent: { scripts: [running] },
    });
    await expect(tools.executeTool("stop_workspace_script", target)).resolves.toEqual({
      content: [],
      structuredContent: { script: { ...stopped, exitCode: 0 } },
    });
    expect(list.mock.calls).toEqual([[workspaceId], [workspaceId]]);
    expect(launch.mock.calls).toEqual([[target], [target]]);
    expect(stop.mock.calls).toEqual([[target]]);
  });
});

function localError(error: string) {
  const failure = { serverId: "srv-local", error };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(failure) }],
    structuredContent: failure,
  };
}
function fixtureJobs() {
  const startedAt = "2026-01-01T00:00:00.000Z";
  const workspace = createPersistedWorkspaceRecord({
    workspaceId: "notes",
    projectId: null,
    cwd: "/fixture/notes",
    kind: "directory",
    displayName: "Notes",
    title: null,
    createdAt: startedAt,
    updatedAt: startedAt,
  });
  const archived = { ...workspace, workspaceId: "old", archivedAt: startedAt };
  const registry: NonNullable<PaseoToolHostDependencies["workspaceRegistry"]> = {
    get: async (id) => [workspace, archived].find((row) => row.workspaceId === id) ?? null,
    listActive: async () => [archived, workspace],
    update: unexpectedPort,
    upsert: unexpectedPort,
  };
  const running: LocalJobSnapshot = {
    jobId: "work-1",
    workspaceId: "notes",
    status: "running",
    startedAt,
    finishedAt: null,
    command: "synthetic-work",
    args: ["fixture"],
    outputTail: ["stage 1"],
    exitCode: null,
    error: null,
    signal: null,
  };
  const canceled: LocalJobSnapshot = {
    ...running,
    status: "canceled",
    finishedAt: "2026-01-01T00:00:01.000Z",
    signal: 15,
    outputTail: ["stage 1", "end"],
    error: "Canceled by remote requester",
  };
  const start = vi.fn<LocalJobService["start"]>().mockResolvedValue(running);
  const get = vi.fn<LocalJobService["get"]>().mockReturnValue(null);
  const wait = vi.fn<LocalJobService["wait"]>().mockResolvedValue(null);
  const cancel = vi.fn<LocalJobService["cancel"]>().mockResolvedValue(null);
  const localJobs = vi.fn(() => ({ start, get, wait, cancel }));
  return {
    dependencies: { workspaceRegistry: registry, localJobs },
    running,
    canceled,
    start,
    get,
    wait,
    cancel,
  };
}

test("runtime inspection excludes archived rows; workspace lookup controls job location and a canceled job remains readable", async () => {
  await withCatalog(async (catalog, options) => {
    const { dependencies, running, canceled, start, get, wait, cancel } = fixtureJobs();
    const tools = createPaseoToolCatalog({ ...options, ...dependencies });
    const request = {
      workspaceId: "notes",
      command: running.command,
      args: running.args,
      timeoutMs: 1200,
    };
    const target = { jobId: running.jobId };
    await expect(catalog.executeTool("inspect_local_runtime", {})).resolves.toEqual(
      localError("Local jobs are not configured"),
    );
    await expect(tools.executeTool("inspect_local_runtime", {})).resolves.toEqual({
      content: [],
      structuredContent: {
        serverId: "srv-local",
        platform: platform(),
        arch: arch(),
        capabilities: ["local.jobs"],
        workspaces: [{ workspaceId: "notes", cwd: "/fixture/notes", title: "Notes" }],
      },
    });
    await expect(
      tools.executeTool("start_local_job", { ...request, workspaceId: "old" }),
    ).resolves.toEqual(localError("Workspace not found: old"));
    await expect(
      tools.executeTool("start_local_job", { ...request, timeoutMs: 1800001 }),
    ).rejects.toThrow(PaseoToolInputError);
    expect(start.mock.calls).toEqual([]);
    const active = { content: [], structuredContent: { ...running, serverId: "srv-local" } };
    const final = { content: [], structuredContent: { ...canceled, serverId: "srv-local" } };
    await expect(tools.executeTool("start_local_job", request)).resolves.toEqual(active);
    expect(start.mock.calls).toEqual([[{ ...request, cwd: "/fixture/notes" }]]);
    wait.mockResolvedValueOnce(running).mockResolvedValueOnce(canceled);
    cancel.mockResolvedValueOnce(canceled);
    get.mockReturnValueOnce(canceled);
    await expect(tools.executeTool("wait_local_job", target)).resolves.toEqual(active);
    await expect(tools.executeTool("cancel_local_job", target)).resolves.toEqual(final);
    await expect(
      tools.executeTool("wait_local_job", { ...target, timeoutMs: 60000 }),
    ).resolves.toEqual(final);
    await expect(tools.executeTool("get_local_job", target)).resolves.toEqual(final);
    expect(wait.mock.calls).toEqual([
      [running.jobId, 30000],
      [running.jobId, 60000],
    ]);
    expect(cancel.mock.calls).toEqual([[running.jobId]]);
    expect(get.mock.calls).toEqual([[running.jobId]]);
  });
});

test("directory restrictions reject local jobs before service access; a read-only caller cannot launch or cancel missing jobs", async () => {
  await withCatalog(async (_catalog, options) => {
    const { dependencies, start, get, wait, cancel } = fixtureJobs();
    const locked = createPaseoToolCatalog({
      ...options,
      ...dependencies,
      callerAgentId: "confined",
      resolveCallerContext: () => ({ lockedCwd: "/fixture/notes" }),
    });
    const reader = createPaseoToolCatalog({
      ...options,
      ...dependencies,
      allowedPermissions: new Set(["workspace.read"]),
    });
    const request = { workspaceId: "notes", command: "synthetic-work" };
    const target = { jobId: "gone" };
    await expect(locked.executeTool("start_local_job", request)).resolves.toEqual(
      localError("Local jobs are unavailable to directory-restricted callers"),
    );
    await expect(locked.executeTool("inspect_local_runtime", {})).resolves.toEqual(
      localError("Local jobs are unavailable to directory-restricted callers"),
    );
    expect(dependencies.localJobs.mock.calls).toEqual([]);
    await expect(reader.executeTool("start_local_job", request)).rejects.toThrow(
      "Paseo tool not found: start_local_job",
    );
    await expect(reader.executeTool("cancel_local_job", target)).rejects.toThrow(
      "Paseo tool not found: cancel_local_job",
    );
    await expect(
      reader.executeTool("wait_local_job", { ...target, timeoutMs: 60001 }),
    ).rejects.toThrow(PaseoToolInputError);
    await expect(reader.executeTool("wait_local_job", target)).resolves.toEqual(
      localError("Unknown local job: gone"),
    );
    await expect(reader.executeTool("get_local_job", target)).resolves.toEqual(
      localError("Unknown local job: gone"),
    );
    expect(start.mock.calls).toEqual([]);
    expect(cancel.mock.calls).toEqual([]);
    expect(wait.mock.calls).toEqual([["gone", 30000]]);
    expect(get.mock.calls).toEqual([["gone"]]);
  });
});
