import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HubHttpClient } from "./hub-client/index.js";
import type { HubCredentialStore } from "./credentials.js";
import type { HubDaemonClient, HubDaemonConnection, HubStatus } from "./daemon-client.js";
import { continueHubGuidedSetup, type HubGuidedSetupEnvironment } from "./init.js";
import { discoverHubBundle } from "./deploy-bundle.js";

const temporaryDirectories: string[] = [];
const daemonTarget = { kind: "endpoint" as const, host: "hub.test:6767" };
const credentials: HubCredentialStore = {
  active: () => null,
  get: () => null,
  save: () => undefined,
  logoutActive: () => null,
};

function status(state: string, hubOrigin: string | null, daemonId: string | null): HubStatus {
  return {
    state,
    daemonId,
    hubOrigin,
    permissions: [],
    connectedAt: null,
    lastError: null,
  };
}

function daemonFor(statuses: readonly HubStatus[]): {
  client: HubDaemonClient;
  connection: HubDaemonConnection;
} {
  const queue = [...statuses];
  const client: HubDaemonClient = {
    connectHub: vi.fn(async () => ({ status: queue[queue.length - 1] ?? statuses[0]! })),
    updateHubPermissions: vi.fn(async () => ({ status: statuses[0]! })),
    getHubStatus: vi.fn(async () => ({ status: queue.shift() ?? statuses.at(-1)! })),
    disconnectHub: vi.fn(async () => ({ status: statuses[0]! })),
    getProvidersSnapshot: vi.fn(async () => ({ entries: [] })),
    close: vi.fn(async () => undefined),
  };
  return { client, connection: { connect: vi.fn(async () => client) } };
}

function continuationEnvironment(
  connection: HubDaemonConnection,
  messages: string[],
): HubGuidedSetupEnvironment {
  return {
    daemonTarget,
    env: {},
    credentials,
    hub: new HubHttpClient(),
    login: { authorize: vi.fn(async () => "unused") },
    daemon: connection,
    reporter: { progress: vi.fn() },
    cwd: () => "/tmp/hub-project",
    isInteractive: () => true,
    prompts: {
      confirm: vi.fn(async () => false),
      select: vi.fn(async () => ""),
      text: vi.fn(async () => ""),
      message: (message) => messages.push(message),
    },
  };
}

async function projectWithWorkflow(workflow: string): Promise<string> {
  const cwd = await mkdtemp(path.join(tmpdir(), "paseo-hub-deploy-laneH70f-"));
  temporaryDirectories.push(cwd);
  await mkdir(path.join(cwd, ".paseo", "workflows"), { recursive: true });
  await writeFile(path.join(cwd, ".paseo", "hub.yml"), "version: 1\n");
  await writeFile(path.join(cwd, ".paseo", "workflows", "main.yml"), workflow);
  return cwd;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
  vi.unstubAllGlobals();
});

describe("Hub init, configuration, and bundle offline behavior", () => {
  it("waits for a reconnecting daemon and reports the resumed Hub setup path", async () => {
    const { client, connection } = daemonFor([
      status("reconnecting", "https://hub.test", "daemon-1"),
      status("connected", "https://hub.test", "daemon-1"),
    ]);
    const messages: string[] = [];

    await continueHubGuidedSetup("https://hub.test", continuationEnvironment(connection, messages));

    expect(client.getHubStatus).toHaveBeenCalledTimes(2);
    expect(messages).toEqual([
      "Configure triggers in Hub: https://hub.test/triggers\nOr scaffold triggers as code: paseo hub init",
    ]);
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it("surfaces a lost daemon relationship while waiting without contacting Hub", async () => {
    const { client, connection } = daemonFor([
      status("reconnecting", "https://hub.test", "daemon-1"),
      status("not_connected", null, null),
    ]);

    await expect(
      continueHubGuidedSetup("https://hub.test", continuationEnvironment(connection, [])),
    ).rejects.toMatchObject({
      code: "HUB_DAEMON_CONNECTION_LOST",
      message: "The daemon lost its Hub relationship while Hub init was waiting for it.",
    });
    expect(client.getHubStatus).toHaveBeenCalledTimes(2);
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it("reads configuration resources through the injected HTTP boundary", async () => {
    const fetchMock = vi.fn(
      async (..._args: Parameters<typeof fetch>): ReturnType<typeof fetch> =>
        new Response(
          JSON.stringify({
            daemons: [{ id: "a50e05af-4f20-4c8f-8dcc-58e5ea360663", slug: "build-studio" }],
            github: [],
            discord: [],
            slack: [{ slug: "paseo", teamName: "Paseo" }],
            linear: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const resources = await new HubHttpClient().listConfigurationResources(
      "https://hub.test",
      "secret-api-key",
    );

    expect(resources).toEqual({
      daemons: [{ id: "a50e05af-4f20-4c8f-8dcc-58e5ea360663", slug: "build-studio" }],
      github: [],
      discord: [],
      slack: [{ slug: "paseo", teamName: "Paseo" }],
      linear: [],
    });
    const [request, init] = fetchMock.mock.calls[0]!;
    expect(String(request)).toBe("https://hub.test/api/v1/configuration-resources");
    expect(init?.headers).toMatchObject({ authorization: "Bearer secret-api-key" });
  });

  it("rejects a legacy Hub TOML configuration before workflow discovery", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "paseo-hub-legacy-laneH70f-"));
    temporaryDirectories.push(cwd);
    await mkdir(path.join(cwd, ".paseo"), { recursive: true });
    await writeFile(path.join(cwd, ".paseo", "hub.toml"), "legacy = true\n");

    await expect(discoverHubBundle({ cwd, project: "paseo" })).rejects.toMatchObject({
      code: "HUB_CONFIGURATION_EXTENSION_UNSUPPORTED",
      message: ".paseo/hub.toml is not supported. Use .paseo/hub.yml.",
    });
  });

  it("reports malformed workflow YAML and an empty workflow directory distinctly", async () => {
    const malformed = await projectWithWorkflow("steps: [\n");
    await expect(discoverHubBundle({ cwd: malformed, project: "paseo" })).rejects.toMatchObject({
      code: "HUB_WORKFLOW_INVALID_YAML",
      message: ".paseo/workflows/main.yml is not valid YAML.",
    });

    const empty = await mkdtemp(path.join(tmpdir(), "paseo-hub-empty-laneH70f-"));
    temporaryDirectories.push(empty);
    await mkdir(path.join(empty, ".paseo", "workflows"), { recursive: true });
    await writeFile(path.join(empty, ".paseo", "hub.yml"), "version: 1\n");
    await expect(discoverHubBundle({ cwd: empty, project: "paseo" })).rejects.toMatchObject({
      code: "HUB_WORKFLOW_MISSING",
      message: ".paseo/workflows must contain at least one direct-child .yml workflow.",
    });
  });
});
