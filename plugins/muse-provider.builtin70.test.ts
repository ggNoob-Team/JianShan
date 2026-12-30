import { describe, expect, it } from "vitest";
import {
  PROVIDER_CAPABILITIES,
  type ProviderEvent,
  type ProviderLaunch,
  type ProviderRegistration,
} from "@getpaseo/plugin/server/provider";
import type { UsageScope } from "@getpaseo/plugin/server/usage";
import { Usage } from "./muse-provider/server/usage.js";
import { actionableError, classifyExit, MuseError } from "./muse-provider/server/errors.js";
import contribute from "./muse-provider/index.server.js";

function launch(env: Record<string, string> = {}): ProviderLaunch {
  return { command: "muse", args: ["serve"], env };
}

function observation(observedAtMs: number) {
  return {
    usage: {
      observedAtMs,
      tier: "Pro",
      window: { resetsAtMs: 1_700_000_000_000, usedPercent: 25, windowDurationMins: 300 },
      weekly: { resetsAtMs: 1_700_100_000_000, usedPercent: 50 },
    },
  };
}

describe("builtin Muse lifecycle and recovery-facing behavior", () => {
  it("classifies exits and preserves actionable recovery diagnostics", () => {
    expect(classifyExit(3, null, "login required").toProviderError()).toEqual({
      code: "credentials",
      message: "Muse host exited (3). login required",
      diagnostic: undefined,
    });
    expect(classifyExit(null, "SIGTERM", "").toProviderError()).toEqual({
      code: "crash",
      message: "Muse host exited (SIGTERM). ",
      diagnostic: undefined,
    });
    expect(
      actionableError(
        new MuseError("authRequired", "credentials missing"),
        launch({ HOME: "/home/test" }),
      ),
    ).toEqual({ code: "authRequired", message: "Run `muse login` or set META_API_KEY." });
    expect(
      actionableError(
        new MuseError("internal", "UnsafePath: permissions"),
        launch({ HOME: "/home/test", XDG_DATA_HOME: "/data" }),
      ),
    ).toEqual({
      code: "unsafePath",
      message:
        "Muse data directory /data/muse requires mode 0700. Set its permissions before retrying.",
    });
    expect(
      actionableError(
        new MuseError("internal", "the automated reviewer is unavailable"),
        launch({ XDG_CONFIG_HOME: "/config" }),
      ),
    ).toEqual({
      code: "defaultProfileUnavailable",
      message:
        "Change permissions.default_profile in /config/muse/settings.json: the automated reviewer is unavailable on this host.",
    });
  });

  it("discovers accounts by scope and selects the newest attached session observation", async () => {
    const usage = new Usage();
    const homeLaunch = launch({ HOME: "/home/test" });
    const configLaunch = launch({ XDG_CONFIG_HOME: "/work/config" });
    const homeAccount = usage.remember(homeLaunch).account;
    const configAccount = usage.remember(configLaunch).account;
    usage.attach("old", homeLaunch, async () => observation(10));
    usage.attach("new", homeLaunch, async () => observation(20));
    usage.attach("empty", configLaunch, async () => ({}));
    const source = usage.registration();

    await expect(source.discover({ kind: "global" })).resolves.toEqual([
      { key: homeAccount, label: "Muse Code", input: { account: homeAccount } },
      { key: configAccount, label: "Muse Code", input: { account: configAccount } },
    ]);
    const sessionScope: UsageScope = {
      kind: "session",
      provider: "muse",
      env: { HOME: "/home/test" },
    };
    await expect(source.discover(sessionScope)).resolves.toEqual([
      { key: homeAccount, label: "Muse Code", input: { account: homeAccount } },
    ]);
    await expect(
      source.discover({ kind: "session", provider: "other", env: { HOME: "/home/test" } }),
    ).resolves.toEqual([]);

    const report = await source.fetch({ account: homeAccount });
    expect(report).toEqual({
      status: "available",
      planLabel: "Pro",
      observedAt: "1970-01-01T00:00:00.020Z",
      windows: [
        {
          id: "five_hour",
          durationSeconds: 18_000,
          label: "5-hour",
          shortLabel: "5h",
          summary: true,
          usedPct: 25,
          remainingPct: 75,
          resetsAt: "2023-11-14T22:13:20.000Z",
          tone: "ok",
        },
        {
          id: "weekly",
          label: "Weekly",
          shortLabel: "wk",
          summary: true,
          usedPct: 50,
          remainingPct: 50,
          resetsAt: "2023-11-16T02:00:00.000Z",
          tone: "ok",
        },
      ],
      details: [{ id: "observed", label: "Observed", value: "1970-01-01T00:00:00.020Z" }],
    });
  });

  it("returns explicit no-quota and error states after an attached session recovers or fails", async () => {
    const usage = new Usage();
    const noQuota = launch({ HOME: "/no-quota" });
    const failed = launch({ HOME: "/failed" });
    const noQuotaAccount = usage.remember(noQuota).account;
    const failedAccount = usage.remember(failed).account;
    usage.attach("no-quota", noQuota, async () => ({}));
    usage.attach("failed", failed, async () => {
      throw new Error("session state unavailable");
    });
    const source = usage.registration();

    await expect(source.fetch({ account: noQuotaAccount })).resolves.toEqual({
      status: "unavailable",
      problem: { kind: "no_quota", detail: "No usage quota reported" },
    });
    await expect(source.fetch({ account: failedAccount })).resolves.toEqual({
      status: "error",
      error: "session state unavailable",
    });
    usage.detach("no-quota");
    await expect(source.fetch({ account: "missing" })).rejects.toThrow(
      "Muse login no longer exists",
    );
  });

  it("reports an unknown Muse session through the prompt failure channel", async () => {
    // Keep the registration object typed by the plugin entry point while exercising only its
    // in-memory connection state; no Muse executable is started for an unknown session.
    let registered: ProviderRegistration | undefined;
    contribute({
      registerUsageSource: () => {},
      registerProvider: (value) => {
        registered = value;
      },
    });
    if (!registered) throw new Error("Muse provider was not registered");
    const connection = await registered.connect({
      launch: launch({ HOME: "/home/test" }),
      versions: [1],
      capabilities: PROVIDER_CAPABILITIES,
    });
    const events: ProviderEvent[] = [];
    connection.onEvent((event: ProviderEvent) => events.push(event));
    await connection.send({
      type: "session.prompt",
      sessionId: "missing",
      prompt: {
        clientMessageId: "client-1",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "hello" }] },
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual([
      {
        type: "session.prompt_result",
        sessionId: "missing",
        clientMessageId: "client-1",
        result: {
          type: "failed",
          error: { code: "unknownSession", message: "Muse session is not open" },
        },
      },
    ]);
    await connection.close();
  });

  it("registers both Muse surfaces and exposes a no-op teardown", () => {
    const providers: unknown[] = [];
    const sources: unknown[] = [];
    const teardown = contribute({
      registerProvider: (provider) => providers.push(provider),
      registerUsageSource: (source) => sources.push(source),
    });
    expect(providers).toHaveLength(1);
    expect(sources).toHaveLength(1);
    expect(teardown()).toBeUndefined();
  });
});
