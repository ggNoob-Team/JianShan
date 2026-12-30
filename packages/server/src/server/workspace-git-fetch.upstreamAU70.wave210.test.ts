import { describe, expect, test } from "vitest";

import type { RunGitCommand } from "../utils/run-git-command.js";
import {
  buildBackgroundFetchEnvOverlay,
  collectWorkspaceGitRemoteRefs,
  diffWorkspaceGitRefs,
  diffWorkspaceGitRemoteRefs,
  isGitFetchAuthError,
  parseWorkspaceGitRefs,
  tryReadWorkspaceGitRefs,
} from "./workspace-git-fetch.js";

function gitResult(stdout: string, overrides?: Partial<Awaited<ReturnType<RunGitCommand>>>) {
  return {
    stdout,
    stderr: "",
    truncated: false,
    exitCode: 0,
    signal: null,
    ...overrides,
  };
}

describe("workspace-git-fetch upstream AU Wave210", () => {
  test("classifies credential, prompt, SSH, and HTTP fetch failures without misclassifying local errors", () => {
    expect(isGitFetchAuthError("fatal: could not read Username for remote")).toBe(true);
    expect(isGitFetchAuthError(new Error("authentication failed"))).toBe(true);
    expect(isGitFetchAuthError({ stderr: "Host key verification failed" })).toBe(true);
    expect(isGitFetchAuthError({ stderr: "HTTP 403 Forbidden" })).toBe(true);
    expect(isGitFetchAuthError("fatal: repository not found")).toBe(false);
    expect(isGitFetchAuthError(new Error("temporary network timeout"))).toBe(false);
    expect(isGitFetchAuthError(null)).toBe(false);
  });

  test("builds a headless Linux overlay when D-Bus autolaunch has no usable socket", async () => {
    await expect(
      buildBackgroundFetchEnvOverlay({
        platform: "linux",
        env: { DBUS_SESSION_BUS_ADDRESS: "autolaunch:" },
        uid: 1000,
        socketExists: async () => false,
      }),
    ).resolves.toEqual({
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
      GCM_INTERACTIVE: "0",
      SSH_ASKPASS: "",
      SSH_ASKPASS_REQUIRE: "never",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/dev/null",
    });
  });

  test("prefers the runtime D-Bus socket and preserves an explicit session address", async () => {
    await expect(
      buildBackgroundFetchEnvOverlay({
        platform: "linux",
        env: { XDG_RUNTIME_DIR: "/memory/run", DBUS_SESSION_BUS_ADDRESS: "" },
        uid: 77,
        socketExists: async (socketPath) => socketPath === "/memory/run/bus",
      }),
    ).resolves.toMatchObject({ DBUS_SESSION_BUS_ADDRESS: "unix:path=/memory/run/bus" });

    await expect(
      buildBackgroundFetchEnvOverlay({
        platform: "linux",
        env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/already/session-bus" },
        uid: null,
        socketExists: async () => false,
      }),
    ).resolves.toEqual({
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
      GCM_INTERACTIVE: "0",
      SSH_ASKPASS: "",
      SSH_ASKPASS_REQUIRE: "never",
    });
  });

  test("keeps non-Linux fetch environments free of Linux-only D-Bus state", async () => {
    await expect(
      buildBackgroundFetchEnvOverlay({
        platform: "darwin",
        env: { DBUS_SESSION_BUS_ADDRESS: "autolaunch:" },
        uid: 1000,
        socketExists: async () => true,
      }),
    ).resolves.toEqual({
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "",
      GCM_INTERACTIVE: "0",
      SSH_ASKPASS: "",
      SSH_ASKPASS_REQUIRE: "never",
    });
  });

  test("parses only valid refs and returns null for failed or malformed Git snapshots", async () => {
    const run: RunGitCommand = async () =>
      gitResult(
        "refs/remotes/origin/main\0aaaaaaaa\nmalformed\nrefs/heads/local\0bbbbbbbb\nrefs/not-a-ref\n",
      );
    await expect(tryReadWorkspaceGitRefs("/memory/repo", run)).resolves.toEqual(
      new Map([
        ["refs/remotes/origin/main", "aaaaaaaa"],
        ["refs/heads/local", "bbbbbbbb"],
      ]),
    );

    const failedRun: RunGitCommand = async () => gitResult("", { exitCode: 1 });
    await expect(tryReadWorkspaceGitRefs("/memory/repo", failedRun)).resolves.toBeNull();

    const malformedRun: RunGitCommand = async () => gitResult("non-ref\0value\n");
    await expect(tryReadWorkspaceGitRefs("/memory/repo", malformedRun)).resolves.toBeNull();
    expect(parseWorkspaceGitRefs("refs/heads/main\0abc\ninvalid\n")).toEqual(
      new Map([["refs/heads/main", "abc"]]),
    );
  });

  test("separates remote ref movement from local ref churn and projects remote names", () => {
    const before = new Map([
      ["refs/remotes/origin/main", "old-main"],
      ["refs/remotes/origin/deleted", "old-deleted"],
      ["refs/heads/local", "old-local"],
    ]);
    const after = new Map([
      ["refs/remotes/origin/main", "new-main"],
      ["refs/remotes/origin/added", "new-added"],
      ["refs/heads/local", "new-local"],
    ]);

    expect(diffWorkspaceGitRefs(before, after)).toEqual({
      remoteChanges: [
        { kind: "moved", ref: "origin/main", beforeOid: "old-main", afterOid: "new-main" },
        { kind: "added", ref: "origin/added", afterOid: "new-added" },
        { kind: "deleted", ref: "origin/deleted", beforeOid: "old-deleted" },
      ],
      nonRemoteRefsChanged: true,
    });
    expect(
      diffWorkspaceGitRemoteRefs(
        new Map([["origin/main", "old"]]),
        new Map([
          ["origin/main", "new"],
          ["upstream/topic", "topic"],
        ]),
      ),
    ).toEqual([
      { kind: "moved", ref: "origin/main", beforeOid: "old", afterOid: "new" },
      { kind: "added", ref: "upstream/topic", afterOid: "topic" },
    ]);
    expect(collectWorkspaceGitRemoteRefs(after)).toEqual(new Set(["origin/main", "origin/added"]));
  });
});
