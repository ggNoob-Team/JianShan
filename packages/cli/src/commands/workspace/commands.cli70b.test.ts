import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runArchiveCommand } from "./archive.js";
import { runCreateCommand } from "./create.js";
import { runLsCommand } from "./ls.js";
import { runRenameCommand } from "./rename.js";
import { runSetupCommand } from "./setup.js";
import { createWorkspaceCommand } from "./index.js";
import type { WorkspaceCreateOptions } from "./create.js";
import type { WorkspaceLsOptions } from "./ls.js";

const mocks = vi.hoisted(() => ({
  connectToDaemon: vi.fn(),
  getDaemonHost: vi.fn(() => "ws://workspace.test:6767"),
  resolveCallerAgentId: vi.fn(async () => undefined),
}));

vi.mock("../../utils/client.js", () => ({
  connectToDaemon: mocks.connectToDaemon,
  getDaemonHost: mocks.getDaemonHost,
}));

vi.mock("../../utils/caller-agent.js", () => ({
  resolveCallerAgentId: mocks.resolveCallerAgentId,
}));

const daemonTarget = { kind: "endpoint" as const, host: "workspace.test:6767" };
const workspaceId = "workspace-1";
const workspace = {
  id: workspaceId,
  projectId: "project-1",
  projectDisplayName: "Paseo",
  projectRootPath: "/repo",
  workspaceDirectory: "/repo",
  projectKind: "git",
  workspaceKind: "local_checkout",
  name: "Paseo",
  background: false,
};

function createClient() {
  return {
    createWorkspace: vi.fn(
      async (): Promise<{ workspace: typeof workspace | null; error: string | null }> => ({
        workspace,
        error: null,
      }),
    ),
    fetchWorkspaces: vi.fn(
      async (): Promise<{
        entries: Array<typeof workspace>;
        pageInfo: { nextCursor: string | null };
      }> => ({
        entries: [workspace],
        pageInfo: { nextCursor: null },
      }),
    ),
    setWorkspaceTitle: vi.fn(async (_id: string, title: string | null) => ({ title })),
    archiveWorkspace: vi.fn(
      async (): Promise<{ archivedAt: string | null; error: string | null }> => ({
        archivedAt: "2026-12-28T00:00:00.000Z",
        error: null,
      }),
    ),
    getLastServerInfoMessage: vi.fn(() => ({ features: { workspaceSetupRun: true } })),
    runWorkspaceSetup: vi.fn(
      async (): Promise<{ started: boolean; error: string | null }> => ({
        started: true,
        error: null,
      }),
    ),
    close: vi.fn(async () => undefined),
  };
}

function createOptions(extra: Partial<WorkspaceCreateOptions> = {}): WorkspaceCreateOptions {
  return { daemonTarget, isolation: "local", path: "/repo", ...extra };
}

describe("workspace CLI command behavior", () => {
  it("registers setup, create, list, rename, and archive commands", () => {
    const command = createWorkspaceCommand();
    expect(command.commands.map((child) => child.name())).toEqual([
      "setup",
      "create",
      "ls",
      "rename",
      "archive",
    ]);
    expect(
      command.commands
        .find((child) => child.name() === "create")
        ?.options.map((option) => option.long),
    ).toContain("--isolation");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDaemonHost.mockReturnValue("ws://workspace.test:6767");
  });

  it("creates a local workspace with title and background state", async () => {
    const client = createClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runCreateCommand(
      createOptions({ title: "Dev", background: true }),
      new Command("test"),
    );

    expect(client.createWorkspace).toHaveBeenCalledWith({
      source: { kind: "directory", path: "/repo" },
      title: "Dev",
      background: true,
    });
    expect(result.data).toMatchObject({ workspaceId, project: "Paseo", isolation: "local" });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("wraps workspace creation failures and closes the client", async () => {
    const client = createClient();
    client.createWorkspace.mockResolvedValue({ workspace: null, error: "workspace rejected" });
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(runCreateCommand(createOptions(), new Command("test"))).rejects.toMatchObject({
      code: "WORKSPACE_CREATE_FAILED",
      message: "workspace rejected",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("lists paginated background workspaces and selects the background schema", async () => {
    const client = createClient();
    client.fetchWorkspaces
      .mockResolvedValueOnce({
        entries: [workspace],
        pageInfo: { nextCursor: "page-2" },
      })
      .mockResolvedValueOnce({
        entries: [{ ...workspace, id: "workspace-2", background: true }],
        pageInfo: { nextCursor: null },
      });
    mocks.connectToDaemon.mockResolvedValue(client);

    const options: WorkspaceLsOptions = { daemonTarget, background: true };
    const result = await runLsCommand(options, new Command("test"));

    expect(client.fetchWorkspaces).toHaveBeenNthCalledWith(1, {
      filter: { includeBackground: true },
      page: { limit: 200 },
    });
    expect(client.fetchWorkspaces).toHaveBeenNthCalledWith(2, {
      filter: { includeBackground: true },
      page: { limit: 200, cursor: "page-2" },
    });
    expect(result.data.map((row) => row.workspaceId)).toEqual([workspaceId, "workspace-2"]);
    expect(result.schema.columns.at(-1)?.header).toBe("BACKGROUND");
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("archives a workspace and reports a missing archive timestamp as failure", async () => {
    const client = createClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runArchiveCommand(workspaceId, { daemonTarget }, new Command("test"));
    expect(result.data).toEqual({
      workspaceId,
      status: "archived",
      archivedAt: "2026-12-28T00:00:00.000Z",
    });

    client.archiveWorkspace.mockResolvedValue({ archivedAt: null, error: null });
    await expect(
      runArchiveCommand(workspaceId, { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "WORKSPACE_ARCHIVE_FAILED",
      message: "Workspace archive did not return an archive timestamp",
    });
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it("rejects setup on an old daemon before issuing the setup request", async () => {
    const client = createClient();
    client.getLastServerInfoMessage.mockReturnValue({ features: { workspaceSetupRun: false } });
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runSetupCommand(workspaceId, { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "DAEMON_UPDATE_REQUIRED",
      message: "Update the host to run workspace setup.",
    });
    expect(client.runWorkspaceSetup).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("returns already-allowed when setup runs without starting a process", async () => {
    const client = createClient();
    client.runWorkspaceSetup.mockResolvedValue({ started: false, error: null });
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runSetupCommand(workspaceId, { daemonTarget }, new Command("test"));

    expect(result.data).toEqual({ workspaceId, status: "already_allowed" });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("wraps rename failures after the daemon has accepted the connection", async () => {
    const client = createClient();
    client.setWorkspaceTitle.mockRejectedValue(new Error("title store unavailable"));
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runRenameCommand(workspaceId, "Dev", { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "WORKSPACE_RENAME_FAILED",
      message: "title store unavailable",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });
});
