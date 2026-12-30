import { describe, expect, test } from "vitest";
import {
  appendWorktreeSetupOutputAccumulator,
  applyWorktreeSetupProgressEvent,
  buildWorktreeSetupDetail,
  createWorktreeSetupOutputAccumulator,
  createWorktreeSetupProgressAccumulator,
  getWorktreeSetupProgressResults,
} from "./worktree-bootstrap.js";

describe("worktree bootstrap lane B70f", () => {
  test("keeps ordered command results and middle-truncates large output", () => {
    const accumulator = createWorktreeSetupProgressAccumulator();
    applyWorktreeSetupProgressEvent(accumulator, {
      type: "command_started",
      index: 0,
      total: 2,
      command: "npm test",
      cwd: "/tmp/worktree",
    });
    const output = createWorktreeSetupOutputAccumulator();
    appendWorktreeSetupOutputAccumulator(output, "head\n");
    appendWorktreeSetupOutputAccumulator(output, "x".repeat(70_000));
    appendWorktreeSetupOutputAccumulator(output, "\ntail");
    accumulator.outputAccumulatorsByIndex.set(1, output);
    applyWorktreeSetupProgressEvent(accumulator, {
      type: "command_completed",
      index: 0,
      total: 2,
      command: "npm test",
      cwd: "/tmp/worktree",
      exitCode: 1,
      durationMs: 42,
      stdout: "",
      stderr: "",
    });
    applyWorktreeSetupProgressEvent(accumulator, {
      type: "command_started",
      index: 1,
      total: 2,
      command: "npm build",
      cwd: "/tmp/worktree",
    });
    applyWorktreeSetupProgressEvent(accumulator, {
      type: "command_completed",
      index: 1,
      total: 2,
      command: "npm build",
      cwd: "/tmp/worktree",
      exitCode: 0,
      durationMs: 10,
      stdout: "ok",
      stderr: "",
    });

    const results = getWorktreeSetupProgressResults(accumulator);
    expect(results.map((result) => result.command)).toEqual(["npm test", "npm build"]);
    const detail = buildWorktreeSetupDetail({
      worktree: { branchName: "feature", worktreePath: "/tmp/worktree" },
      results,
      outputAccumulatorsByIndex: accumulator.outputAccumulatorsByIndex,
    });
    expect(detail).toMatchObject({
      type: "worktree_setup",
      worktreePath: "/tmp/worktree",
      branchName: "feature",
      truncated: true,
    });
    expect(detail.commands.map((command) => command.status)).toEqual(["failed", "completed"]);
    expect(detail.commands[0]?.log).toContain("...<output truncated in the middle>...");
    expect(detail.commands[0]?.exitCode).toBe(1);
  });

  test("renders running and failed command states without inventing completion data", () => {
    const accumulator = createWorktreeSetupProgressAccumulator();
    applyWorktreeSetupProgressEvent(accumulator, {
      type: "command_started",
      index: 0,
      total: 1,
      command: "setup",
      cwd: "/tmp/worktree",
    });
    const [result] = getWorktreeSetupProgressResults(accumulator);
    expect(result).toEqual({
      command: "setup",
      cwd: "/tmp/worktree",
      stdout: "",
      stderr: "",
      exitCode: null,
      durationMs: 0,
    });
    const detail = buildWorktreeSetupDetail({
      worktree: { branchName: "feature", worktreePath: "/tmp/worktree" },
      results: [result],
    });
    expect(detail.commands).toEqual([
      {
        index: 1,
        command: "setup",
        cwd: "/tmp/worktree",
        log: "",
        status: "running",
        exitCode: null,
      },
    ]);
  });
});
