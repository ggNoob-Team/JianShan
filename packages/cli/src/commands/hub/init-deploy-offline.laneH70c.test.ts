import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HubHttpClient } from "./hub-client/index.js";
import {
  continueHubGuidedSetup,
  runHubGuidedSetup,
  type HubGuidedSetupEnvironment,
} from "./init.js";
import type { HubCredentialStore } from "./credentials.js";
import type { HubDaemonClient, HubDaemonConnection, HubStatus } from "./daemon-client.js";
import { discoverHubBundle } from "./deploy-bundle.js";

const temporaryDirectories: string[] = [];
const daemonTarget = { kind: "endpoint" as const, host: "hub.test:6767" };

const credentials: HubCredentialStore = {
  active: () => null,
  get: () => null,
  save: () => undefined,
  logoutActive: () => null,
};

function daemonClient(status: HubStatus): HubDaemonClient {
  return {
    connectHub: vi.fn(async () => ({ status })),
    updateHubPermissions: vi.fn(async () => ({ status })),
    getHubStatus: vi.fn(async () => ({ status })),
    disconnectHub: vi.fn(async () => ({ status })),
    getProvidersSnapshot: vi.fn(async () => ({ entries: [] })),
    close: vi.fn(async () => undefined),
  };
}

function setupEnvironment(
  status: HubStatus,
  messages: string[],
  interactive: boolean,
): HubGuidedSetupEnvironment {
  const client = daemonClient(status);
  const daemon: HubDaemonConnection = {
    connect: vi.fn(async () => client),
  };
  return {
    daemonTarget,
    env: {},
    credentials,
    hub: new HubHttpClient(),
    login: { authorize: vi.fn(async () => "unused") },
    daemon,
    reporter: { progress: vi.fn() },
    cwd: () => "/offline/project",
    isInteractive: () => interactive,
    prompts: {
      confirm: vi.fn(async () => false),
      select: vi.fn(async () => ""),
      text: vi.fn(async () => ""),
      message: (message) => messages.push(message),
    },
  };
}

async function temporaryProject(): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "paseo-hub-laneH70c-"));
  temporaryDirectories.push(cwd);
  return cwd;
}

async function writeWorkflow(cwd: string, content: string): Promise<void> {
  await mkdir(path.join(cwd, ".paseo", "workflows"), { recursive: true });
  await writeFile(path.join(cwd, ".paseo", "hub.yml"), "version: 1\n");
  await writeFile(path.join(cwd, ".paseo", "workflows", "main.yml"), content);
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("offline Hub init and deployment boundaries", () => {
  it("rejects hub init before credentials, prompts, or network work in a noninteractive shell", async () => {
    const environment = setupEnvironment(
      {
        state: "not_connected",
        daemonId: null,
        hubOrigin: null,
        permissions: [],
        connectedAt: null,
        lastError: null,
      },
      [],
      false,
    );

    await expect(runHubGuidedSetup(environment)).rejects.toMatchObject({
      code: "HUB_INIT_INTERACTIVE_REQUIRED",
      message: "paseo hub init requires a TTY.",
    });
  });

  it("reports a conflicting daemon Hub origin without prompting or attempting a connection", async () => {
    const messages: string[] = [];
    const environment = setupEnvironment(
      {
        state: "connected",
        daemonId: "daemon-1",
        hubOrigin: "https://other.test",
        permissions: ["hub.execute"],
        connectedAt: "2026-12-28T00:00:00.000Z",
        lastError: null,
      },
      messages,
      true,
    );

    await continueHubGuidedSetup("https://hub.test", environment);

    expect(messages).toEqual([
      "This daemon is connected to https://other.test. Disconnect it before connecting to https://hub.test.",
      "Configure triggers in Hub: https://hub.test/triggers\nOr scaffold triggers as code: paseo hub init",
    ]);
    expect(environment.prompts?.confirm).not.toHaveBeenCalled();
  });

  it("rejects a missing project slug before touching the project directory", async () => {
    await expect(discoverHubBundle({ cwd: "/path/that/does/not/exist" })).rejects.toMatchObject({
      code: "HUB_PROJECT_REQUIRED",
      message: "Project is required. Pass --project <slug>.",
    });
    await expect(
      discoverHubBundle({ cwd: "/path/that/does/not/exist", project: "Bad Project" }),
    ).rejects.toMatchObject({
      code: "HUB_INVALID_PROJECT",
      message: "Project must be a bare slug such as my-project.",
    });
  });

  it("reports the distinct offline bundle errors for missing workflows and unsupported files", async () => {
    const missing = await temporaryProject();
    await mkdir(path.join(missing, ".paseo"), { recursive: true });
    await writeFile(path.join(missing, ".paseo", "hub.yml"), "version: 1\n");
    await expect(discoverHubBundle({ cwd: missing, project: "paseo" })).rejects.toMatchObject({
      code: "HUB_WORKFLOW_DIRECTORY_MISSING",
      message: ".paseo/workflows does not exist.",
    });

    const unsupported = await temporaryProject();
    await writeWorkflow(unsupported, "steps: []\n");
    await writeFile(path.join(unsupported, ".paseo", "workflows", "notes.txt"), "not a workflow\n");
    await expect(discoverHubBundle({ cwd: unsupported, project: "paseo" })).rejects.toMatchObject({
      code: "HUB_WORKFLOW_EXTENSION_UNSUPPORTED",
      message: ".paseo/workflows/notes.txt must use the .yml extension.",
    });
  });

  it("rejects encoded partial traversal and accepts a safe encoded partial path", async () => {
    const unsafe = await temporaryProject();
    await writeWorkflow(
      unsafe,
      "steps:\n  - prompt:\n      - include: partials/%2e%2e/secret.md\n",
    );
    await expect(discoverHubBundle({ cwd: unsafe, project: "paseo" })).rejects.toMatchObject({
      code: "HUB_PARTIAL_PATH_INVALID",
      message: expect.stringContaining("outside .paseo/workflows/partials"),
    });

    const safe = await temporaryProject();
    await writeWorkflow(safe, "steps:\n  - prompt:\n      - include: partials%2Fgreeting.md\n");
    await mkdir(path.join(safe, ".paseo", "workflows", "partials"), { recursive: true });
    await writeFile(path.join(safe, ".paseo", "workflows", "partials", "greeting.md"), "Hello\n");

    const bundle = await discoverHubBundle({ cwd: safe, project: "paseo" });
    expect(bundle.projectSlug).toBe("paseo");
    expect(bundle.workflowCount).toBe(1);
    expect(bundle.files.map((file) => file.path)).toEqual([
      ".paseo/hub.yml",
      ".paseo/workflows/main.yml",
      ".paseo/workflows/partials/greeting.md",
    ]);
  });
});
