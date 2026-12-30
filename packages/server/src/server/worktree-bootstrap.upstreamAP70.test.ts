import { mkdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { PaseoConfig } from "@getpaseo/protocol/paseo-config-schema";
import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import type { ProjectConfigStore } from "../utils/paseo-config-file.js";
import type { TerminalManager } from "../terminal/terminal-manager.js";
import type { TerminalSession } from "../terminal/terminal.js";
import { WorkspaceScriptRuntimeStore } from "./workspace-script-runtime-store.js";
import { runWorktreeAutoTerminals, spawnWorkspaceScript } from "./worktree-bootstrap.js";

interface TerminalRecord {
  id: string;
  cwd: string;
  workspaceId: string;
  sent: string[];
  env: Record<string, string> | undefined;
}

function createMemoryTerminalManager(managerOptions?: {
  failForWorkspaceIds?: ReadonlySet<string>;
}): {
  manager: TerminalManager;
  records: TerminalRecord[];
} {
  const records: TerminalRecord[] = [];
  let nextId = 1;
  const sessions = new Map<string, TerminalSession>();
  const failForWorkspaceIds = managerOptions?.failForWorkspaceIds ?? new Set<string>();

  const manager: TerminalManager = {
    async getTerminals(cwd, getOptions) {
      return records
        .filter(
          (record) =>
            record.cwd === cwd &&
            (!getOptions?.workspaceId || record.workspaceId === getOptions.workspaceId),
        )
        .map((record) => sessions.get(record.id))
        .filter((session): session is TerminalSession => session !== undefined);
    },
    async createTerminal(createOptions) {
      if (failForWorkspaceIds.has(createOptions.workspaceId)) {
        throw new Error(`terminal dependency failed for ${createOptions.workspaceId}`);
      }
      const record: TerminalRecord = {
        id: `memory-terminal-${nextId++}`,
        cwd: createOptions.cwd,
        workspaceId: createOptions.workspaceId,
        sent: [],
        env: createOptions.env,
      };
      const session: TerminalSession = {
        id: record.id,
        name: createOptions.name ?? "Memory terminal",
        cwd: createOptions.cwd,
        workspaceId: createOptions.workspaceId,
        send: (message) => {
          if (message.type === "input") record.sent.push(message.data);
        },
        subscribe: () => () => {},
        onExit: () => () => {},
        onCommandFinished: () => () => {},
        onTitleChange: () => () => {},
        onActivityChange: () => () => {},
        getSize: () => ({ rows: 24, cols: 80 }),
        hasOutput: () => true,
        getReplayPreamble: () => "",
        getTitle: () => undefined,
        getActivity: () => null,
        setActivity: () => {},
        clearActivityAttention: () => false,
        getExitInfo: () => null,
        kill: () => {},
        killAndWait: async () => {},
      };
      records.push(record);
      sessions.set(record.id, session);
      return session;
    },
    registerCwdEnv: () => {},
    validateTerminalActivityToken: () => "unknown",
    getTerminal: (id) => sessions.get(id),
    replayTerminal: async () => null,
    setTerminalTitle: async () => false,
    setTerminalActivity: async () => false,
    clearTerminalAttention: async () => false,
    killTerminal: () => {},
    killTerminalAndWait: async () => {},
    captureTerminal: async () => ({ lines: [], totalLines: 0 }),
    listDirectories: () => [...new Set(records.map((record) => record.cwd))],
    killAll: () => {},
    subscribeTerminalsChanged: () => () => {},
    subscribeTerminalActivity: () => () => {},
    subscribeTerminalWorkspaceContributionChanged: () => () => {},
  };

  return { manager, records };
}

function createConfigStore(
  configs: ReadonlyMap<string, PaseoConfig>,
): Pick<ProjectConfigStore, "read"> {
  return {
    async read(repoRoot) {
      const config = configs.get(repoRoot);
      return config ? { ok: true, config } : { ok: true, config: null };
    },
  };
}

function createPlainScriptConfig(command: string): PaseoConfig {
  return { scripts: { verify: { command } } };
}

let root: string;

beforeEach(async () => {
  root = await createTempDir("worktree-bootstrap-upstream-ap70-", { cleanup: "manual" });
});

afterEach(async () => {
  await removeTempDir(root);
});

describe("worktree bootstrap upstream AP70", () => {
  test("bootstraps independent worktree terminals with each directory and environment", async () => {
    const firstCwd = path.join(root, "worktree-a");
    const secondCwd = path.join(root, "worktree-b");
    await mkdir(firstCwd);
    await mkdir(secondCwd);
    const configs = new Map<string, PaseoConfig>([
      [
        firstCwd,
        {
          worktree: { setup: [], teardown: [], terminals: [{ name: "A", command: "pnpm dev:a" }] },
        },
      ],
      [
        secondCwd,
        {
          worktree: { setup: [], teardown: [], terminals: [{ name: "B", command: "pnpm dev:b" }] },
        },
      ],
    ]);
    const { manager, records } = createMemoryTerminalManager();
    const projectConfigStore = createConfigStore(configs);

    await Promise.all([
      runWorktreeAutoTerminals({
        workspaceId: "workspace-a",
        worktree: { branchName: "feature-a", worktreePath: firstCwd },
        workspaceCwd: firstCwd,
        runtimeEnv: {
          PASEO_SOURCE_CHECKOUT_PATH: "/source-a",
          PASEO_ROOT_PATH: firstCwd,
          PASEO_WORKTREE_PATH: firstCwd,
          PASEO_BRANCH_NAME: "feature-a",
          PASEO_WORKTREE_PORT: "4101",
        },
        terminalManager: manager,
        projectConfigStore,
      }),
      runWorktreeAutoTerminals({
        workspaceId: "workspace-b",
        worktree: { branchName: "feature-b", worktreePath: secondCwd },
        workspaceCwd: secondCwd,
        runtimeEnv: {
          PASEO_SOURCE_CHECKOUT_PATH: "/source-b",
          PASEO_ROOT_PATH: secondCwd,
          PASEO_WORKTREE_PATH: secondCwd,
          PASEO_BRANCH_NAME: "feature-b",
          PASEO_WORKTREE_PORT: "4102",
        },
        terminalManager: manager,
        projectConfigStore,
      }),
    ]);

    expect(records).toEqual([
      expect.objectContaining({
        cwd: firstCwd,
        workspaceId: "workspace-a",
        sent: ["pnpm dev:a\r"],
        env: expect.objectContaining({
          PASEO_ROOT_PATH: firstCwd,
          PASEO_BRANCH_NAME: "feature-a",
        }),
      }),
      expect.objectContaining({
        cwd: secondCwd,
        workspaceId: "workspace-b",
        sent: ["pnpm dev:b\r"],
        env: expect.objectContaining({
          PASEO_ROOT_PATH: secondCwd,
          PASEO_BRANCH_NAME: "feature-b",
        }),
      }),
    ]);
  });

  test("continues preparing other terminals when one external terminal dependency fails", async () => {
    const failedCwd = path.join(root, "failed-worktree");
    const healthyCwd = path.join(root, "healthy-worktree");
    await mkdir(failedCwd);
    await mkdir(healthyCwd);
    const configs = new Map<string, PaseoConfig>([
      [
        failedCwd,
        { worktree: { setup: [], teardown: [], terminals: [{ command: "pnpm failed" }] } },
      ],
      [
        healthyCwd,
        { worktree: { setup: [], teardown: [], terminals: [{ command: "pnpm healthy" }] } },
      ],
    ]);
    const { manager, records } = createMemoryTerminalManager({
      failForWorkspaceIds: new Set(["workspace-failed"]),
    });
    const projectConfigStore = createConfigStore(configs);

    await expect(
      runWorktreeAutoTerminals({
        workspaceId: "workspace-failed",
        worktree: { branchName: "failed", worktreePath: failedCwd },
        workspaceCwd: failedCwd,
        runtimeEnv: {
          PASEO_SOURCE_CHECKOUT_PATH: "/source",
          PASEO_ROOT_PATH: failedCwd,
          PASEO_WORKTREE_PATH: failedCwd,
          PASEO_BRANCH_NAME: "failed",
          PASEO_WORKTREE_PORT: "4201",
        },
        terminalManager: manager,
        projectConfigStore,
      }),
    ).resolves.toBeUndefined();

    await runWorktreeAutoTerminals({
      workspaceId: "workspace-healthy",
      worktree: { branchName: "healthy", worktreePath: healthyCwd },
      workspaceCwd: healthyCwd,
      runtimeEnv: {
        PASEO_SOURCE_CHECKOUT_PATH: "/source",
        PASEO_ROOT_PATH: healthyCwd,
        PASEO_WORKTREE_PATH: healthyCwd,
        PASEO_BRANCH_NAME: "healthy",
        PASEO_WORKTREE_PORT: "4202",
      },
      terminalManager: manager,
      projectConfigStore,
    });

    expect(records).toEqual([
      expect.objectContaining({
        cwd: healthyCwd,
        workspaceId: "workspace-healthy",
        sent: ["pnpm healthy\r"],
      }),
    ]);
  });

  test("leaves no runtime registration when a script terminal cannot be created", async () => {
    const cwd = path.join(root, "script-worktree");
    await mkdir(cwd);
    const runtimeStore = new WorkspaceScriptRuntimeStore();
    const { manager, records } = createMemoryTerminalManager({
      failForWorkspaceIds: new Set(["workspace-script"]),
    });
    const failure = new Error("terminal dependency failed for workspace-script");

    await expect(
      spawnWorkspaceScript({
        repoRoot: cwd,
        workspaceId: "workspace-script",
        branchName: "feature-script",
        scriptName: "verify",
        runtimeStore,
        terminalManager: manager,
        projectConfigStore: createConfigStore(
          new Map([[cwd, createPlainScriptConfig("pnpm verify")]]),
        ),
      }),
    ).rejects.toThrow(failure.message);

    expect(records).toEqual([]);
    expect(runtimeStore.get({ workspaceId: "workspace-script", scriptName: "verify" })).toBeNull();
  });

  test("reports project configuration failure without creating a terminal or leaking runtime state", async () => {
    const cwd = path.join(root, "invalid-config-worktree");
    await mkdir(cwd);
    const runtimeStore = new WorkspaceScriptRuntimeStore();
    const { manager, records } = createMemoryTerminalManager();
    const projectConfigStore: Pick<ProjectConfigStore, "read"> = {
      async read() {
        return {
          ok: false,
          configPath: path.join(cwd, "paseo.json"),
          error: new Error("config dependency failed"),
        };
      },
    };

    await expect(
      spawnWorkspaceScript({
        repoRoot: cwd,
        workspaceId: "workspace-invalid-config",
        branchName: "feature-invalid-config",
        scriptName: "verify",
        runtimeStore,
        terminalManager: manager,
        projectConfigStore,
      }),
    ).rejects.toThrow("Failed to parse paseo.json");

    expect(records).toEqual([]);
    expect(
      runtimeStore.get({ workspaceId: "workspace-invalid-config", scriptName: "verify" }),
    ).toBeNull();
  });
});
