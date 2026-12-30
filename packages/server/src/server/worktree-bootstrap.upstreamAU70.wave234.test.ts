import { describe, expect, test } from "vitest";

import type { PaseoConfig } from "@getpaseo/protocol/paseo-config-schema";
import type { TerminalManager } from "../terminal/terminal-manager.js";
import type { TerminalSession } from "../terminal/terminal.js";
import {
  applyWorktreeSetupProgressEvent,
  buildWorktreeSetupDetail,
  createWorktreeSetupProgressAccumulator,
  getWorktreeSetupProgressResults,
  runWorktreeAutoTerminals,
} from "./worktree-bootstrap.js";
import type { WorktreeSetupCommandResult } from "../utils/worktree.js";

interface TerminalRecord {
  sent: string[];
  hasOutput: boolean;
}

function createMemoryTerminalManager(
  options: {
    create?: (record: TerminalRecord) => TerminalSession;
  } = {},
): { manager: TerminalManager; records: TerminalRecord[] } {
  const records: TerminalRecord[] = [];
  const manager: TerminalManager = {
    getTerminals: async () => [],
    createTerminal: async () => {
      const record: TerminalRecord = { sent: [], hasOutput: true };
      records.push(record);
      return options.create?.(record) ?? createTerminalSession(record);
    },
    registerCwdEnv: () => {},
    validateTerminalActivityToken: () => "unknown",
    getTerminal: () => undefined,
    replayTerminal: async () => null,
    setTerminalTitle: async () => false,
    setTerminalActivity: async () => false,
    clearTerminalAttention: async () => false,
    killTerminal: () => {},
    killTerminalAndWait: async () => {},
    captureTerminal: async () => ({ lines: [], totalLines: 0 }),
    listDirectories: () => [],
    killAll: () => {},
    subscribeTerminalsChanged: () => () => {},
    subscribeTerminalActivity: () => () => {},
    subscribeTerminalWorkspaceContributionChanged: () => () => {},
  };
  return { manager, records };
}

function createTerminalSession(record: TerminalRecord): TerminalSession {
  return {
    id: "memory-terminal",
    name: "memory",
    cwd: "/memory/worktree",
    workspaceId: "workspace-234",
    send: (message) => {
      if (message.type === "input") record.sent.push(message.data);
    },
    subscribe: () => () => {},
    onExit: () => () => {},
    onCommandFinished: () => () => {},
    onTitleChange: () => () => {},
    onActivityChange: () => () => {},
    getSize: () => ({ rows: 24, cols: 80 }),
    hasOutput: () => record.hasOutput,
    getReplayPreamble: () => "",
    getTitle: () => undefined,
    getActivity: () => null,
    setActivity: () => {},
    clearActivityAttention: () => false,
    getExitInfo: () => null,
    kill: () => {},
    killAndWait: async () => {},
  };
}

function configWithTerminal(command: string): PaseoConfig {
  return { worktree: { setup: [], teardown: [], terminals: [{ name: "bootstrap", command }] } };
}

const baseOptions = {
  workspaceId: "workspace-234",
  worktree: { worktreePath: "/memory/worktree", branchName: "feature/234" },
  workspaceCwd: "/memory/worktree",
  runtimeEnv: {
    PASEO_SOURCE_CHECKOUT_PATH: "/memory/source",
    PASEO_ROOT_PATH: "/memory/source",
    PASEO_WORKTREE_PATH: "/memory/worktree",
    PASEO_BRANCH_NAME: "feature/234",
    PASEO_WORKTREE_PORT: "0",
  },
};

describe("worktree-bootstrap upstream AU Wave234", () => {
  test("accumulates out-of-order progress and returns results in command order", () => {
    const accumulator = createWorktreeSetupProgressAccumulator();
    applyWorktreeSetupProgressEvent(accumulator, {
      type: "command_completed",
      index: 2,
      total: 2,
      command: "second",
      cwd: "/memory/worktree",
      stdout: "done",
      stderr: "",
      exitCode: 0,
      durationMs: 20,
    });
    applyWorktreeSetupProgressEvent(accumulator, {
      type: "command_started",
      index: 1,
      total: 2,
      command: "first",
      cwd: "/memory/worktree",
    });

    expect(getWorktreeSetupProgressResults(accumulator)).toEqual([
      expect.objectContaining({ command: "first", exitCode: null, cwd: "/memory/worktree" }),
      expect.objectContaining({ command: "second", exitCode: 0 }),
    ]);
  });

  test("builds command detail with failed and running statuses", () => {
    const results: WorktreeSetupCommandResult[] = [
      { command: "running", cwd: "/memory", stdout: "", stderr: "", exitCode: null, durationMs: 0 },
      {
        command: "failed",
        cwd: "/memory",
        stdout: "out",
        stderr: "err",
        exitCode: 2,
        durationMs: 3,
      },
    ];

    expect(buildWorktreeSetupDetail({ worktree: baseOptions.worktree, results })).toEqual({
      type: "worktree_setup",
      worktreePath: "/memory/worktree",
      branchName: "feature/234",
      log: "",
      commands: [
        expect.objectContaining({ command: "running", status: "running", exitCode: null }),
        expect.objectContaining({
          command: "failed",
          status: "failed",
          exitCode: 2,
          durationMs: 3,
        }),
      ],
    });
  });

  test("does nothing when the terminal manager is unavailable", async () => {
    await expect(
      runWorktreeAutoTerminals({
        ...baseOptions,
        terminalManager: null,
        projectConfigStore: {
          read: async () => ({ ok: true, config: configWithTerminal("echo ready") }),
        },
      }),
    ).resolves.toBeUndefined();
  });

  test("creates configured terminals with runtime environment and sends commands", async () => {
    const memory = createMemoryTerminalManager();
    await runWorktreeAutoTerminals({
      ...baseOptions,
      terminalManager: memory.manager,
      projectConfigStore: {
        read: async () => ({ ok: true, config: configWithTerminal("pnpm dev") }),
      },
    });

    expect(memory.records).toHaveLength(1);
    expect(memory.records[0]?.sent).toEqual(["pnpm dev\r"]);
  });

  test("continues after a terminal creation failure", async () => {
    let attempts = 0;
    const memory = createMemoryTerminalManager();
    memory.manager.createTerminal = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("terminal unavailable");
      const record = { sent: [], hasOutput: true } satisfies TerminalRecord;
      memory.records.push(record);
      return createTerminalSession(record);
    };

    await expect(
      runWorktreeAutoTerminals({
        ...baseOptions,
        terminalManager: memory.manager,
        projectConfigStore: {
          read: async () => ({
            ok: true,
            config: {
              worktree: {
                setup: [],
                teardown: [],
                terminals: [
                  { name: "one", command: "one" },
                  { name: "two", command: "two" },
                ],
              },
            },
          }),
        },
      }),
    ).resolves.toBeUndefined();
    expect(attempts).toBe(2);
    expect(memory.records[0]?.sent).toEqual(["two\r"]);
  });
});
