import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import { createTerminalManager, type TerminalManager } from "./terminal-manager.js";

const tempDirs: string[] = [];
let manager: TerminalManager | undefined;

afterEach(async () => {
  const activeManager = manager;
  if (activeManager) {
    const sessionGroups = await Promise.all(
      activeManager.listDirectories().map((cwd) => activeManager.getTerminals(cwd)),
    );
    for (const group of sessionGroups) {
      for (const session of group) {
        await activeManager.killTerminalAndWait(session.id, {
          gracefulTimeoutMs: 100,
          forceTimeoutMs: 100,
        });
      }
    }
    activeManager.killAll();
    manager = undefined;
  }
  while (tempDirs.length > 0) {
    const path = tempDirs.pop();
    if (path) removeTempDirSync(path);
  }
});

async function waitForCondition(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("condition did not become true");
}

function terminalIds(terminals: ReadonlyArray<{ id: string }>): string[] {
  return terminals.map((terminal) => terminal.id);
}

function createCwd(name: string): string {
  const path = createTempDirSync(`terminal-manager-deep-${name}-`);
  tempDirs.push(path);
  return path;
}

describe("terminal manager deep coverage", () => {
  it("merges closest inherited env, injects activity variables, captures output, and cleans up on exit", async () => {
    manager = createTerminalManager({
      getTerminalActivityUrl: () => "http://activity.test/ingest",
    });
    const root = createCwd("env");
    const nested = join(root, "packages", "server");
    mkdirSync(nested, { recursive: true });
    const marker = join(nested, "marker.txt");
    manager.registerCwdEnv({ cwd: root, env: { ROOT_ONLY: "root", SHARED: "root" } });
    manager.registerCwdEnv({ cwd: nested, env: { ROOT_ONLY: "nested", SHARED: "nested" } });

    const session = await manager.createTerminal({
      id: "deep-terminal",
      cwd: nested,
      workspaceId: "workspace-a",
      name: "Runner",
      title: "Initial",
      activityToken: "activity-token",
      command: process.execPath,
      args: [
        "-e",
        `require('fs').writeFileSync(${JSON.stringify(marker)}, JSON.stringify({root:process.env.ROOT_ONLY,shared:process.env.SHARED,id:process.env.PASEO_TERMINAL_ID,token:process.env.PASEO_ACTIVITY_TOKEN,url:process.env.PASEO_TERMINAL_ACTIVITY_URL})); process.stdout.write('hello from terminal\\n')`,
      ],
    });

    await waitForCondition(() => existsSync(marker));
    expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({
      root: "nested",
      shared: "nested",
      id: "deep-terminal",
      token: "activity-token",
      url: "http://activity.test/ingest",
    });
    await waitForCondition(() => manager?.getTerminal("deep-terminal") === undefined);
    expect(manager.validateTerminalActivityToken("deep-terminal", "activity-token")).toBe(
      "unknown",
    );
    expect(session.getExitInfo()).toMatchObject({ exitCode: 0, signal: null });
  });

  it("filters workspace queries, emits activity transitions, and reports workspace contribution changes", async () => {
    manager = createTerminalManager();
    const cwd = createCwd("events");
    const subdir = join(cwd, "subdir");
    mkdirSync(subdir);
    const terminalSnapshots: Array<{ cwd: string; ids: string[] }> = [];
    const activityEvents: Array<{ state: string | null; previous: string | null }> = [];
    const contributionEvents: string[] = [];
    const unsubscribeTerminals = manager.subscribeTerminalsChanged((event) => {
      terminalSnapshots.push({
        cwd: event.cwd,
        ids: terminalIds(event.terminals),
      });
      throw new Error("listener failure must be isolated");
    });
    const unsubscribeActivity = manager.subscribeTerminalActivity((event) => {
      activityEvents.push({
        state: event.activity?.state ?? null,
        previous: event.previous?.state ?? null,
      });
      throw new Error("activity listener failure must be isolated");
    });
    const unsubscribeContribution = manager.subscribeTerminalWorkspaceContributionChanged(
      (event) => {
        contributionEvents.push(`${event.terminalId}:${event.workspaceId}`);
        throw new Error("contribution listener failure must be isolated");
      },
    );

    const first = await manager.createTerminal({ cwd, workspaceId: "workspace-a", id: "first" });
    await manager.createTerminal({
      cwd: subdir,
      workspaceId: "workspace-b",
      id: "second",
    });
    expect((await manager.getTerminals(cwd)).map((terminal) => terminal.id)).toEqual([
      "first",
      "second",
    ]);
    expect(
      (await manager.getTerminals(cwd, { workspaceId: "workspace-a" })).map(
        (terminal) => terminal.id,
      ),
    ).toEqual(["first"]);
    expect(
      (await manager.getTerminals(cwd, { workspaceId: "missing" })).map((terminal) => terminal.id),
    ).toEqual([]);

    expect(manager.validateTerminalActivityToken("first", "wrong")).toBe("invalid");
    expect(manager.validateTerminalActivityToken("first", "unknown")).toBe("invalid");
    expect(manager.validateTerminalActivityToken("missing", "token")).toBe("unknown");
    await expect(manager.setTerminalActivity("first", "working")).resolves.toBe(true);
    await expect(manager.setTerminalActivity("first", "attention")).resolves.toBe(true);
    await expect(manager.clearTerminalAttention("first")).resolves.toBe(true);
    expect(activityEvents).toEqual([
      { state: "working", previous: null },
      { state: "idle", previous: "working" },
      { state: "idle", previous: "idle" },
    ]);
    expect(contributionEvents).toEqual([
      "first:workspace-a",
      "first:workspace-a",
      "first:workspace-a",
    ]);
    expect(terminalSnapshots).toContainEqual({ cwd: subdir, ids: ["second"] });
    expect(terminalSnapshots.at(-1)).toEqual({ cwd, ids: ["first"] });

    await expect(manager.setTerminalTitle("first", "Renamed")).resolves.toBe(true);
    expect(first.getTitle()).toBe("Renamed");
    await expect(manager.setTerminalTitle("missing", "ignored")).resolves.toBe(false);
    await expect(manager.setTerminalActivity("missing", "working")).resolves.toBe(false);
    await expect(manager.clearTerminalAttention("missing")).resolves.toBe(false);
    await manager.killTerminalAndWait("first");
    expect(manager.getTerminal("first")).toBeUndefined();
    manager.killTerminal("second");
    expect(manager.listDirectories()).toEqual([]);

    unsubscribeTerminals();
    unsubscribeActivity();
    unsubscribeContribution();
  });

  it("uses explicit activity URL overrides and returns empty state for unknown terminals", async () => {
    manager = createTerminalManager({ getTerminalActivityUrl: () => "http://default.test" });
    const cwd = createCwd("unknown");
    expect(manager.getTerminal("missing")).toBeUndefined();
    await expect(manager.captureTerminal("missing")).resolves.toEqual({ lines: [], totalLines: 0 });
    await manager.createTerminal({
      id: "override",
      cwd,
      workspaceId: "workspace",
      activityToken: "token",
      activityUrl: null,
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 10000)"],
    });
    expect(manager.validateTerminalActivityToken("override", "token")).toBe("valid");
    expect(manager.listDirectories()).toEqual([cwd]);
    await manager.killTerminalAndWait("override", { gracefulTimeoutMs: 100, forceTimeoutMs: 100 });
    expect(manager.listDirectories()).toEqual([]);
  });
});
