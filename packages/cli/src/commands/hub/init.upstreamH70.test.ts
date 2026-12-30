import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { HubHttpClient } from "./hub-client/index.js";
import type { HubCredentialStore } from "./credentials.js";
import type { HubDaemonClient, HubDaemonConnection, HubStatus } from "./daemon-client.js";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import {
  continueHubGuidedSetup,
  runHubGuidedSetup,
  type HubGuidedSetupEnvironment,
} from "./init.js";

const connectMock = vi.hoisted(() => ({ runHubConnect: vi.fn(async () => undefined) }));
vi.mock("./connect.js", () => ({ runHubConnect: connectMock.runHubConnect }));

const daemonTarget = { kind: "endpoint" as const, host: "hub.test:6767" };
const credentials: HubCredentialStore = {
  active: () => null,
  get: () => null,
  save: () => undefined,
  logoutActive: () => null,
};

function status(state: string, origin: string | null, daemonId: string | null): HubStatus {
  return {
    state,
    daemonId,
    hubOrigin: origin,
    permissions: [],
    connectedAt: null,
    lastError: null,
  };
}

function makeConnectionEnvironment(
  statuses: readonly HubStatus[],
  confirmations: boolean[],
  messages: string[],
) {
  const queue = [...statuses];
  const client: HubDaemonClient = {
    connectHub: vi.fn(async () => ({
      status: status("connected", "https://hub.test", "daemon-1"),
    })),
    updateHubPermissions: vi.fn(async () => ({
      status: status("connected", "https://hub.test", "daemon-1"),
    })),
    getHubStatus: vi.fn(async () => ({
      status: queue.shift() ?? status("connected", "https://hub.test", "daemon-1"),
    })),
    disconnectHub: vi.fn(async () => ({ status: status("not_connected", null, null) })),
    getProvidersSnapshot: vi.fn(async () => ({ entries: [] })),
    close: vi.fn(async () => undefined),
  };
  const daemon: HubDaemonConnection = { connect: vi.fn(async () => client) };
  const prompts = {
    confirm: vi.fn(async () => confirmations.shift() ?? false),
    select: vi.fn(async () => ""),
    text: vi.fn(async () => ""),
    message: (message: string) => messages.push(message),
  };
  const setup: HubGuidedSetupEnvironment = {
    daemonTarget,
    env: {},
    credentials,
    hub: new HubHttpClient(),
    login: { authorize: vi.fn(async () => "unused") },
    daemon,
    reporter: { progress: vi.fn() },
    cwd: () => "/tmp/hub-init-upstream",
    isInteractive: () => true,
    prompts,
  };
  return { client, prompts, setup };
}

function fullInitEnvironment(cwd: string, selections: string[], textValues: string[]) {
  const daemonClient: HubDaemonClient = {
    connectHub: vi.fn(async () => ({
      status: status("connected", "https://hub.test", "daemon-1"),
    })),
    updateHubPermissions: vi.fn(async () => ({
      status: status("connected", "https://hub.test", "daemon-1"),
    })),
    getHubStatus: vi.fn(async () => ({
      status: status("connected", "https://hub.test", "daemon-1"),
    })),
    disconnectHub: vi.fn(async () => ({ status: status("not_connected", null, null) })),
    getProvidersSnapshot: vi.fn(async () => ({
      entries: [
        {
          provider: "codex",
          status: "ready",
          enabled: true,
          label: "Codex",
          models: [{ provider: "codex", id: "gpt-5", label: "GPT-5", isDefault: true }],
          modes: [{ id: "full-access", label: "Full access" }],
          defaultModeId: "full-access",
        } satisfies ProviderSnapshotEntry,
      ],
    })),
    close: vi.fn(async () => undefined),
  };
  const daemon: HubDaemonConnection = { connect: vi.fn(async () => daemonClient) };
  const hub = new HubHttpClient();
  const validateTrigger = vi.fn(
    async (): Promise<{ name: string; valid: true }> => ({ name: "slack-help", valid: true }),
  );
  const installTrigger = vi.fn(
    async (): Promise<{
      triggerId: string;
      name: string;
      version: number;
      revisionId: string;
      active: true;
    }> => ({
      triggerId: "trigger-1",
      name: "slack-help",
      version: 1,
      revisionId: "revision-1",
      active: true,
    }),
  );
  hub.listConfigurationResources = vi.fn(async () => ({
    daemons: [{ id: "daemon-1", slug: "build-studio" }],
    github: [],
    slack: [{ slug: "slack-paseo", teamName: "Paseo" }],
    discord: [],
    linear: [],
  }));
  hub.validateTrigger = validateTrigger;
  hub.installTrigger = installTrigger;
  const prompt = {
    confirm: vi.fn(async () => true),
    select: vi.fn(async () => selections.shift() ?? ""),
    text: vi.fn(async () => textValues.shift() ?? ""),
    message: vi.fn(),
  };
  const environment: HubGuidedSetupEnvironment = {
    daemonTarget,
    env: {},
    credentials: {
      ...credentials,
      active: () => ({ origin: "https://hub.test", credential: "secret" }),
      get: () => ({ origin: "https://hub.test", credential: "secret" }),
    },
    hub,
    login: { authorize: vi.fn(async () => "secret") },
    daemon,
    reporter: { progress: vi.fn() },
    cwd: () => cwd,
    isInteractive: () => true,
    prompts: prompt,
  };
  return { environment, prompt, validateTrigger, installTrigger, daemonClient };
}

describe("official Hub init interaction recovery", () => {
  it("cancels daemon connection cleanly and leaves the resumable guidance visible", async () => {
    const messages: string[] = [];
    const fixture = makeConnectionEnvironment(
      [status("not_connected", null, null)],
      [false],
      messages,
    );

    await continueHubGuidedSetup("https://hub.test", fixture.setup);

    expect(fixture.prompts.confirm).toHaveBeenCalledOnce();
    expect(connectMock.runHubConnect).not.toHaveBeenCalled();
    expect(messages).toEqual([
      "Skipped daemon connection. Connect later with: paseo hub connect https://hub.test",
      "Configure triggers in Hub: https://hub.test/triggers\nOr scaffold triggers as code: paseo hub init",
    ]);
    expect(fixture.client.close).toHaveBeenCalledOnce();
  });

  it("retries a declined connection with injected prompts and grants no execution permission", async () => {
    const firstMessages: string[] = [];
    const first = makeConnectionEnvironment(
      [status("not_connected", null, null)],
      [false],
      firstMessages,
    );
    await continueHubGuidedSetup("https://hub.test", first.setup);

    const messages: string[] = [];
    const second = makeConnectionEnvironment(
      [
        status("not_connected", null, null),
        status("not_connected", null, null),
        status("connected", "https://hub.test", "daemon-1"),
      ],
      [true, false],
      messages,
    );
    await continueHubGuidedSetup("https://hub.test", second.setup);

    expect(connectMock.runHubConnect).toHaveBeenCalledWith(
      "https://hub.test",
      { permissions: [], daemonTarget },
      expect.objectContaining({
        credentials,
        daemon: expect.objectContaining({ connect: expect.any(Function) }),
      }),
    );
    expect(messages).toContain(
      "Daemon connected with no permissions.\n\nEnable Hub automations later:\n  paseo hub permissions grant hub.execute",
    );
    expect(messages).toContain(
      "Configure triggers in Hub: https://hub.test/triggers\nOr scaffold triggers as code: paseo hub init",
    );
  });
});

describe("Hub init scaffold interactions", () => {
  it("creates and validates a trigger without deploying when the user declines deployment", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "paseo-hub-init-upstream-"));
    const fixture = fullInitEnvironment(cwd, ["codex", "gpt-5", "full-access"], ["U123"]);
    fixture.prompt.confirm.mockResolvedValue(false);

    await runHubGuidedSetup(fixture.environment, {
      origin: "https://hub.test",
      daemonId: "daemon-1",
      deploy: false,
    });

    const triggerPath = path.join(cwd, ".paseo", "triggers", "slack-help.yml");
    expect(await readFile(triggerPath, "utf8")).toContain("slack.mention");
    expect(fixture.validateTrigger).toHaveBeenCalledOnce();
    expect(fixture.installTrigger).not.toHaveBeenCalled();
    await rm(cwd, { recursive: true });
  });

  it("surfaces validation failure without writing a scaffold, then succeeds on retry", async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), "paseo-hub-init-retry-"));
    const fixture = fullInitEnvironment(cwd, ["codex", "gpt-5", "full-access"], ["U456"]);
    fixture.validateTrigger.mockRejectedValueOnce(new Error("Hub validation unavailable"));

    await expect(
      runHubGuidedSetup(fixture.environment, {
        origin: "https://hub.test",
        daemonId: "daemon-1",
        deploy: false,
      }),
    ).rejects.toThrow("Hub validation unavailable");
    await expect(
      readFile(path.join(cwd, ".paseo", "triggers", "slack-help.yml")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    fixture.prompt.select
      .mockResolvedValueOnce("codex")
      .mockResolvedValueOnce("gpt-5")
      .mockResolvedValueOnce("full-access");
    fixture.prompt.text.mockResolvedValueOnce("U456");
    await runHubGuidedSetup(fixture.environment, {
      origin: "https://hub.test",
      daemonId: "daemon-1",
      deploy: false,
    });
    expect(fixture.validateTrigger).toHaveBeenCalledTimes(2);
    await rm(cwd, { recursive: true });
  });
});
