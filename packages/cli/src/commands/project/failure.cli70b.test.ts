import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runCreateCommand } from "./create.js";
import { runDeleteCommand } from "./delete.js";
import { runLsCommand } from "./ls.js";
import { runRenameCommand } from "./rename.js";

const mocks = vi.hoisted(() => ({ connectToDaemon: vi.fn() }));

vi.mock("../../utils/client.js", async () => {
  const actual =
    await vi.importActual<typeof import("../../utils/client.js")>("../../utils/client.js");
  return { ...actual, connectToDaemon: mocks.connectToDaemon };
});

const daemonTarget = { kind: "endpoint" as const, host: "projects.test:6767" };
const project = {
  projectId: "project-1",
  projectDisplayName: "Paseo",
  projectCustomName: null,
  projectRootPath: "/repo",
  projectKind: "git" as const,
};

function createClient() {
  return {
    addProject: vi.fn(
      async (): Promise<{ project: typeof project | null; error: string | null }> => ({
        project,
        error: null,
      }),
    ),
    listProjects: vi.fn(async () => ({ projects: [project] })),
    renameProject: vi.fn(async (_id: string, name: string | null) => ({ customName: name })),
    removeProject: vi.fn(async () => ({ removedWorkspaceIds: ["workspace-1"] })),
    close: vi.fn(async () => undefined),
  };
}

describe("project CLI failure and cleanup behavior", () => {
  beforeEach(() => vi.clearAllMocks());

  it("wraps project creation failures returned by the daemon and closes the client", async () => {
    const client = createClient();
    client.addProject.mockResolvedValue({ project: null, error: "project already exists" });
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runCreateCommand("/repo", { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "PROJECT_CREATE_FAILED",
      message: "project already exists",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("preserves a structured daemon error while cleaning up a rename", async () => {
    const client = createClient();
    client.renameProject.mockRejectedValue({
      code: "PROJECT_NOT_FOUND",
      message: "Unknown project",
    });
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runRenameCommand("missing", "Paseo", { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND", message: "Unknown project" });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("wraps an API failure from project deletion and closes the client", async () => {
    const client = createClient();
    client.removeProject.mockRejectedValue(new Error("project is still in use"));
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runDeleteCommand("project-1", { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "PROJECT_DELETE_FAILED",
      message: "project is still in use",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("always closes the client when listing projects throws", async () => {
    const client = createClient();
    client.listProjects.mockRejectedValue(new Error("project index unavailable"));
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(runLsCommand({ daemonTarget }, new Command("test"))).rejects.toThrow(
      "project index unavailable",
    );
    expect(client.close).toHaveBeenCalledOnce();
  });
});
