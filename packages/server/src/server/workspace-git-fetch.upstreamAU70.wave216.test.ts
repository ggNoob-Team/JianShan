import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import type { RunGitCommand } from "../utils/run-git-command.js";
import { fetchWorkspaceGitRemote } from "./workspace-git-fetch.js";

const oldOid = "a".repeat(40);
const newOid = "b".repeat(40);

function result(
  stdout: string,
  overrides: Partial<Awaited<ReturnType<RunGitCommand>>> = {},
): Awaited<ReturnType<RunGitCommand>> {
  return {
    stdout,
    stderr: "",
    truncated: false,
    exitCode: 0,
    signal: null,
    ...overrides,
  };
}

function refSnapshot(oid: string): string {
  return `refs/remotes/origin/main\0${oid}\nrefs/heads/local\0${oldOid}\n`;
}

describe("fetchWorkspaceGitRemote upstream AU Wave216", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) removeTempDirSync(root);
  });

  function objectsDir(): string {
    const root = createTempDirSync("workspace-git-fetch-wave216-", { cleanup: "manual" });
    roots.push(root);
    const objects = join(root, "objects");
    mkdirSync(objects);
    return objects;
  }

  test("forwards a successful remote movement and observer phases", async () => {
    let snapshots = 0;
    const phases: Array<"before" | "after"> = [];
    const run: RunGitCommand = async (args) => {
      if (args[0] === "for-each-ref") {
        snapshots += 1;
        return result(snapshots === 1 ? refSnapshot(oldOid) : refSnapshot(newOid));
      }
      if (args.includes("fetch")) {
        return result(`  ${oldOid} ${newOid} refs/remotes/origin/main\n`);
      }
      if (args[0] === "update-ref") {
        return result("");
      }
      throw new Error(`unexpected git command: ${args.join(" ")}`);
    };

    await expect(
      fetchWorkspaceGitRemote(
        "/offline/repo",
        { onRefSnapshot: (phase) => phases.push(phase) },
        run,
        { objectsDir: objectsDir() },
      ),
    ).resolves.toMatchObject({
      changes: [{ kind: "moved", ref: "origin/main", beforeOid: oldOid, afterOid: newOid }],
      nonRemoteRefsChanged: false,
      error: null,
    });
    expect(phases).toEqual(["before", "after"]);
    expect(snapshots).toBe(2);
  });

  test("retains before/after snapshots and forwards a fetch failure for recovery", async () => {
    const phases: Array<"before" | "after"> = [];
    let snapshots = 0;
    const run: RunGitCommand = async (args) => {
      if (args[0] === "for-each-ref") {
        snapshots += 1;
        return result(refSnapshot(oldOid));
      }
      if (args.includes("fetch")) {
        return result("", { exitCode: 1, stderr: "fatal: temporary remote failure" });
      }
      throw new Error(`unexpected git command: ${args.join(" ")}`);
    };

    const fetched = await fetchWorkspaceGitRemote(
      "/offline/repo",
      { onRefSnapshot: (phase) => phases.push(phase) },
      run,
      { objectsDir: objectsDir() },
    );

    expect(fetched).toMatchObject({
      changes: [],
      nonRemoteRefsChanged: false,
      error: expect.any(Error),
    });
    expect(String(fetched.error)).toContain("Git fetch failed");
    expect(phases).toEqual(["before", "after"]);
    expect(snapshots).toBe(2);
  });

  test("returns an unclassified result when the initial snapshot cannot be read", async () => {
    const phases: Array<"before" | "after"> = [];
    let snapshotAttempts = 0;
    const run: RunGitCommand = async (args) => {
      if (args[0] === "for-each-ref") {
        snapshotAttempts += 1;
        if (snapshotAttempts === 1) throw new Error("refs unavailable before fetch");
        return result(refSnapshot(newOid));
      }
      if (args.includes("fetch")) {
        return result("", { exitCode: 1, stderr: "fatal: fetch unavailable" });
      }
      throw new Error(`unexpected git command: ${args.join(" ")}`);
    };

    await expect(
      fetchWorkspaceGitRemote(
        "/offline/repo",
        { onRefSnapshot: (phase) => phases.push(phase) },
        run,
        { objectsDir: objectsDir() },
      ),
    ).resolves.toMatchObject({ changes: null, error: expect.any(Error) });
    expect(phases).toEqual([]);
  });

  test("skips snapshots for a warm no-op fetch and reports an empty change set", async () => {
    const phases: Array<"before" | "after"> = [];
    const commands: string[][] = [];
    const run: RunGitCommand = async (args) => {
      commands.push(args);
      if (args.includes("fetch")) return result("");
      throw new Error(`unexpected git command: ${args.join(" ")}`);
    };

    await expect(
      fetchWorkspaceGitRemote(
        "/offline/repo",
        { onRefSnapshot: (phase) => phases.push(phase) },
        run,
        { objectsDir: objectsDir(), skipRefSnapshotsWhenNoOp: true },
      ),
    ).resolves.toEqual({
      changes: [],
      nonRemoteRefsChanged: false,
      error: null,
      objectsDir: expect.any(String),
    });
    expect(phases).toEqual([]);
    expect(commands.some((args) => args[0] === "for-each-ref")).toBe(false);
  });
});
