import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { WorkspaceGitServiceImpl } from "./workspace-git-service.js";

const roots: string[] = [];
function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
function repo(): string {
  const root = createTempDirSync("paseo-git-lane-b70i-");
  roots.push(root);
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.name", "lane-b70i"]);
  git(root, ["config", "user.email", "lane-b70i@example.invalid"]);
  writeFileSync(path.join(root, "file.txt"), "base\n");
  git(root, ["add", "file.txt"]);
  git(root, ["-c", "commit.gpgsign=false", "commit", "-m", "base"]);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) {
    removeTempDirSync(root);
  }
});

describe("workspace git service lane B70i", () => {
  test("deduplicates concurrent forced reads and invalidates the diff cache after a refresh", async () => {
    const cwd = repo();
    writeFileSync(path.join(cwd, "file.txt"), "first\n");
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(cwd, ".paseo-home"),
    });
    try {
      const [first, second] = await Promise.all([
        service.getSnapshot(cwd, { force: true, includeForge: false, reason: "first" }),
        service.getSnapshot(cwd, { force: true, includeForge: false, reason: "second" }),
      ]);
      expect(first.git).toMatchObject({ isGit: true, isDirty: true, currentBranch: "main" });
      expect(second).toEqual(first);
      const before = await service.getCheckoutDiff(cwd, { mode: "uncommitted" });
      expect(before.diff).toContain("first");
      writeFileSync(path.join(cwd, "file.txt"), "second\n");
      const cached = await service.getCheckoutDiff(cwd, { mode: "uncommitted" });
      expect(cached.diff).toContain("first");
      await service.refresh(cwd, { priority: "high" });
      const after = await service.getCheckoutDiff(
        cwd,
        { mode: "uncommitted" },
        { force: true, reason: "refresh-cache" },
      );
      expect(after.diff).toContain("second");
      expect(after.diff).not.toContain("first");
    } finally {
      await service.dispose();
    }
  });

  test("releases workspace and snapshot listeners without later callbacks", async () => {
    const cwd = repo();
    const service = new WorkspaceGitServiceImpl({
      logger: pino({ level: "silent" }),
      paseoHome: path.join(cwd, ".paseo-home"),
    });
    const workspaceSnapshots: string[] = [];
    const globalSnapshots: string[] = [];
    try {
      const workspace = service.registerWorkspace({ cwd }, (snapshot) => {
        workspaceSnapshots.push(snapshot.git.currentBranch ?? "none");
      });
      const global = service.onSnapshotUpdated((snapshot) => {
        globalSnapshots.push(snapshot.cwd);
      });
      await service.getSnapshot(cwd, { force: true, includeForge: false, reason: "notify" });
      expect(workspaceSnapshots).toEqual(["main"]);
      expect(globalSnapshots).toEqual([cwd]);
      workspace.unsubscribe();
      global.unsubscribe();
      await service.getSnapshot(cwd, { force: true, includeForge: false, reason: "released" });
      expect(workspaceSnapshots).toEqual(["main"]);
      expect(globalSnapshots).toEqual([cwd]);
    } finally {
      await service.dispose();
    }
  });
});
