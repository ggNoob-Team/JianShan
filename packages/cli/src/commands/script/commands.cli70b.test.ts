import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { connectWorkspaceScriptClient } from "./shared.js";
import { runLsCommand } from "./ls.js";
import { runStartCommand } from "./start.js";
import { runStopCommand } from "./stop.js";
import { createScriptCommand } from "./index.js";
import type { WorkspaceScriptCommandOptions } from "./shared.js";
import type { WorkspaceScriptPayload } from "@getpaseo/protocol/messages";

const mocks = vi.hoisted(() => ({
  connectToDaemon: vi.fn(),
  getDaemonHost: vi.fn(() => "ws://scripts.test:6767"),
}));

vi.mock("../../utils/client.js", () => ({
  connectToDaemon: mocks.connectToDaemon,
  getDaemonHost: mocks.getDaemonHost,
}));

const daemonTarget = { kind: "endpoint" as const, host: "scripts.test:6767" };
const workspaceId = "workspace-1";
const script = {
  scriptName: "web",
  type: "service",
  hostname: "web--repo.localhost",
  lifecycle: "running",
  health: "healthy",
  port: 3000,
  proxyUrl: "https://workspace.example/web",
  exitCode: null,
  terminalId: "terminal-1",
} satisfies WorkspaceScriptPayload;

function createClient() {
  return {
    getLastServerInfoMessage: vi.fn(() => ({ features: { workspaceScriptManagement: true } })),
    fetchWorkspaces: vi.fn(async () => ({
      entries: [
        { id: workspaceId, workspaceDirectory: "/repo" },
        { id: "other", workspaceDirectory: "/other" },
      ],
      pageInfo: { nextCursor: null },
    })),
    listWorkspaceScripts: vi.fn(
      async (): Promise<{ scripts: WorkspaceScriptPayload[]; error: string | null }> => ({
        scripts: [script],
        error: null,
      }),
    ),
    startWorkspaceScriptWithStatus: vi.fn(
      async (): Promise<{ script: WorkspaceScriptPayload | null; error: string | null }> => ({
        script,
        error: null,
      }),
    ),
    stopWorkspaceScript: vi.fn(
      async (): Promise<{ script: WorkspaceScriptPayload | null; error: string | null }> => ({
        script: { ...script, lifecycle: "stopped" },
        error: null,
      }),
    ),
    close: vi.fn(async () => undefined),
  };
}

function options(
  extra: Partial<WorkspaceScriptCommandOptions> = {},
): WorkspaceScriptCommandOptions {
  return { daemonTarget, cwd: "/repo", ...extra };
}

describe("workspace script CLI commands", () => {
  it("registers list, start, and stop as the script command surface", () => {
    const command = createScriptCommand();
    expect(command.commands.map((child) => child.name())).toEqual(["ls", "start", "stop"]);
    expect(command.commands.find((child) => child.name() === "start")?.helpInformation()).toContain(
      "<name>",
    );
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDaemonHost.mockReturnValue("ws://scripts.test:6767");
  });

  it("uses an explicit workspace id without looking up the current directory", async () => {
    const client = createClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runLsCommand(options({ workspace: workspaceId }), new Command("test"));

    expect(client.listWorkspaceScripts).toHaveBeenCalledWith(workspaceId);
    expect(client.fetchWorkspaces).not.toHaveBeenCalled();
    expect(result.data).toEqual([script]);
  });

  it("resolves a directory to one workspace and rejects ambiguous or missing directories", async () => {
    const client = createClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(runLsCommand(options(), new Command("test"))).resolves.toMatchObject({
      type: "list",
      data: [script],
    });

    client.fetchWorkspaces.mockResolvedValue({
      entries: [
        { id: "first", workspaceDirectory: "/repo" },
        { id: "second", workspaceDirectory: "/repo" },
      ],
      pageInfo: { nextCursor: null },
    });
    await expect(runLsCommand(options(), new Command("test"))).rejects.toMatchObject({
      code: "WORKSPACE_AMBIGUOUS",
      message: "Multiple workspaces use /repo",
    });

    client.fetchWorkspaces.mockResolvedValue({
      entries: [{ id: "other", workspaceDirectory: "/other" }],
      pageInfo: { nextCursor: null },
    });
    await expect(runLsCommand(options(), new Command("test"))).rejects.toMatchObject({
      code: "WORKSPACE_NOT_FOUND",
      message: "No Paseo workspace found for /repo",
    });
    expect(client.close).toHaveBeenCalledTimes(3);
  });

  it("rejects hosts without script-management support and closes the client", async () => {
    const client = createClient();
    client.getLastServerInfoMessage.mockReturnValue({
      features: { workspaceScriptManagement: false },
    });
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(connectWorkspaceScriptClient(daemonTarget)).rejects.toMatchObject({
      code: "DAEMON_UPDATE_REQUIRED",
      message: "Update the host to use workspace script management.",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("lists scripts by directory and returns the real script metadata", async () => {
    const client = createClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runLsCommand(options(), new Command("test"));

    expect(client.listWorkspaceScripts).toHaveBeenCalledWith(workspaceId);
    expect(result.data).toEqual([script]);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("wraps a list failure and still closes the client", async () => {
    const client = createClient();
    client.listWorkspaceScripts.mockResolvedValue({
      scripts: [],
      error: "script registry unavailable",
    });
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(runLsCommand(options(), new Command("test"))).rejects.toMatchObject({
      code: "WORKSPACE_SCRIPT_LIST_FAILED",
      message: "Failed to list workspace scripts: script registry unavailable",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("starts and stops a named script with the selected workspace", async () => {
    const client = createClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    const started = await runStartCommand(
      "web",
      options({ workspace: workspaceId }),
      new Command("test"),
    );
    expect(client.startWorkspaceScriptWithStatus).toHaveBeenCalledWith(workspaceId, "web");
    expect(started.data).toEqual(script);

    const stopped = await runStopCommand(
      "web",
      options({ workspace: workspaceId }),
      new Command("test"),
    );
    expect(client.stopWorkspaceScript).toHaveBeenCalledWith(workspaceId, "web");
    expect(stopped.data.lifecycle).toBe("stopped");
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it("reports missing start metadata as a command error", async () => {
    const client = createClient();
    client.startWorkspaceScriptWithStatus.mockResolvedValue({ script: null, error: null });
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(runStartCommand("web", options(), new Command("test"))).rejects.toMatchObject({
      code: "WORKSPACE_SCRIPT_START_FAILED",
      message: "Script 'web' did not return status metadata",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });
});
