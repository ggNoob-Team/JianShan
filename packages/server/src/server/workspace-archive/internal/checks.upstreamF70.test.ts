import { describe, expect, it, vi } from "vitest";
import type { WorkspaceArchiveWarning } from "@getpaseo/protocol/messages";
import type { ManagedAgent } from "../../agent/agent-manager.js";
import { MockLoadTestAgentSession } from "../../agent/providers/mock-load-test-agent.js";
import type { WorkspaceBacking } from "./backing.js";
import {
  createBackingDisposalCheck,
  createRunningAgentsCheck,
  formatArchiveWarningsSummary,
  runArchiveChecks,
  type WorkspaceArchiveCheck,
  type WorkspaceArchiveCheckTarget,
} from "./checks.js";

const target: WorkspaceArchiveCheckTarget = {
  workspaceIds: ["one", "two"],
  actorAgentId: "actor",
  backing: null,
  willDispose: false,
};
const pluginWarning: WorkspaceArchiveWarning = {
  code: "pending",
  message: "Upload pending",
  plugin: { id: "files", name: "Sync" },
};
const dirty: WorkspaceArchiveWarning = {
  code: "directory.not_empty",
  params: { entries: 2 },
  message: "Two files remain",
};

function agent(
  id: string,
  workspaceId: string | undefined,
  overrides: {
    lifecycle?: "idle" | "running";
    activeTurnId?: string;
    pendingTurnClaim?: ManagedAgent["pendingTurnClaim"];
  } = {},
): ManagedAgent {
  const config: ManagedAgent["config"] = { provider: "mock", cwd: "/virtual/shared" };
  const session = new MockLoadTestAgentSession({ config, sessionId: id });
  return {
    id,
    workspaceId,
    session,
    config,
    cwd: config.cwd,
    provider: session.provider,
    capabilities: session.capabilities,
    lifecycle: overrides.lifecycle ?? "idle",
    activeTurnId: overrides.activeTurnId ?? null,
    activeTurnStartedAt: null,
    activeForegroundTurnId: null,
    pendingTurnClaim: overrides.pendingTurnClaim ?? null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    availableModes: [],
    currentModeId: null,
    pendingPermissions: new Map(),
    bufferedPermissionResolutions: new Map(),
    inFlightPermissionResponses: new Set(),
    policyAnsweredPermissions: new Set(),
    persistence: null,
    lastUserMessageAt: null,
    attention: { requiresAttention: false },
    foregroundTurnWaiters: new Set(),
    finalizedForegroundTurnIds: new Set(),
    unsubscribeSession: null,
    labels: {},
    metadata: {},
  };
}

function backing(
  key: string,
  inspectDisposal: WorkspaceBacking["inspectDisposal"],
): WorkspaceBacking {
  return {
    key,
    path: `/virtual/${key}`,
    ownedByPaseo: true,
    inspectDisposal,
    prepareDisposal: async () => {
      throw new Error("Checks cannot prepare teardown");
    },
    dispose: async () => {
      throw new Error("Checks cannot delete a backing");
    },
  };
}
function plugin(name: string, check: WorkspaceArchiveCheck["check"]): WorkspaceArchiveCheck {
  return { name, kind: "plugin", check };
}
function waitForCancellation(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function deferredWarnings() {
  let finish!: (warnings: WorkspaceArchiveWarning[]) => void;
  const promise = new Promise<WorkspaceArchiveWarning[]>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

describe("workspace archive safety checks", () => {
  it("starts plugins together but reads live agent and disk state only after the slowest one, returning built-ins first", async () => {
    const signal = new AbortController().signal;
    const slow = deferredWarnings();
    const actions: string[] = [];
    const agents: ManagedAgent[] = [];
    const diskWarnings: WorkspaceArchiveWarning[] = [];
    const inspect = vi.fn<WorkspaceBacking["inspectDisposal"]>(async () => {
      actions.push("inspect");
      return [...diskWarnings];
    });
    const input = { ...target, willDispose: true, backing: backing("shared", inspect) };
    const running = createRunningAgentsCheck({
      listAgents: () => {
        actions.push("agents");
        return agents;
      },
    });
    const first = vi.fn<WorkspaceArchiveCheck["check"]>(() => {
      actions.push("slow");
      return slow.promise;
    });
    const fastWarning = { message: "Busy editor" };
    const checks = [
      running,
      plugin("upload", first),
      createBackingDisposalCheck(),
      plugin("editor", async () => {
        actions.push("fast");
        return [fastWarning];
      }),
    ];
    const pending = runArchiveChecks(checks, input, { signal });
    expect(actions).toEqual(["slow", "fast"]);
    expect(first).toHaveBeenCalledExactlyOnceWith(input, { signal });
    agents.push(agent("new", "two", { lifecycle: "running" }));
    diskWarnings.push(dirty);
    slow.finish([pluginWarning]);
    const warnings = await pending;
    expect(actions).toEqual(["slow", "fast", "agents", "inspect"]);
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ signal });
    expect(warnings).toEqual([
      {
        code: "agents.running",
        params: { count: 1 },
        message: "1 agent is still running and will be stopped.",
      },
      dirty,
      pluginWarning,
      fastWarning,
    ]);
    expect(formatArchiveWarningsSummary(warnings)).toBe(
      "1 agent is still running and will be stopped. (+3 more warnings)",
    );
    agents.length = 0;
    diskWarnings.length = 0;
    await expect(runArchiveChecks(checks, input, { signal })).resolves.toEqual([
      pluginWarning,
      fastWarning,
    ]);
    expect(inspect).toHaveBeenCalledTimes(2);
  });

  it("counts each live, active or claimed agent once but not the actor, idle peers or other workspace records", async () => {
    const listAgents = vi.fn(() => [
      agent("actor", "one", { lifecycle: "running" }),
      agent("outside", "three", { activeTurnId: "other" }),
      agent("legacy", undefined, { lifecycle: "running" }),
      agent("idle", "one"),
      agent("busy", "one", { lifecycle: "running", activeTurnId: "turn-1" }),
      agent("active", "two", { activeTurnId: "turn-2" }),
      agent("replacing", "one", { pendingTurnClaim: "replacement" }),
      agent("queued", "two", { pendingTurnClaim: "queued_follow_up" }),
    ]);
    const check = createRunningAgentsCheck({ listAgents });
    const options = { signal: new AbortController().signal };
    await expect(check.check({ ...target, workspaceIds: [] }, options)).resolves.toEqual([]);
    expect(listAgents).not.toHaveBeenCalled();
    await expect(
      check.check({ ...target, workspaceIds: ["one", "two", "one"] }, options),
    ).resolves.toEqual([
      {
        code: "agents.running",
        params: { count: 4 },
        message: "4 agents are still running and will be stopped.",
      },
    ]);
    await expect(
      check.check({ ...target, workspaceIds: ["three"], actorAgentId: "outside" }, options),
    ).resolves.toEqual([]);
  });

  it("shares a pending inspection by backing key only for disposable targets, never across unrelated backings", async () => {
    const signal = new AbortController().signal;
    const inspectDisposalCache = new Map<string, Promise<WorkspaceArchiveWarning[]>>();
    const check = createBackingDisposalCheck({ inspectDisposalCache });
    const pending = deferredWarnings();
    const inspect = vi.fn(() => pending.promise);
    const alias = vi.fn(async () => [pluginWarning]);
    const first = { ...target, willDispose: true, backing: backing("common", inspect) };
    expect(await check.check({ ...first, willDispose: false }, { signal })).toEqual([]);
    expect(await check.check({ ...first, backing: null }, { signal })).toEqual([]);
    expect(inspect).not.toHaveBeenCalled();
    const a = check.check(first, { signal });
    const b = check.check(
      { ...first, workspaceIds: ["two"], backing: backing("common", alias) },
      { signal },
    );
    expect(inspect).toHaveBeenCalledExactlyOnceWith({ signal });
    expect(alias).not.toHaveBeenCalled();
    expect(await check.check({ ...first, backing: backing("other", alias) }, { signal })).toEqual([
      pluginWarning,
    ]);
    pending.finish([dirty]);
    expect(await Promise.all([a, b])).toEqual([[dirty], [dirty]]);
    expect(inspectDisposalCache.size).toBe(2);
    expect(alias).toHaveBeenCalledTimes(1);
  });

  it("reports independent failures in stable order and includes attributed plugin warnings even for legacy clients", async () => {
    const signal = new AbortController().signal;
    const inspect = vi
      .fn<WorkspaceBacking["inspectDisposal"]>()
      .mockRejectedValue(new Error("Inspection denied"));
    const input = { ...target, backing: backing("test", inspect), willDispose: true };
    const checks = [
      plugin("sync", async () => [pluginWarning]),
      plugin("empty", async () => {
        throw new Error("  ");
      }),
      createBackingDisposalCheck(),
      plugin("broken", vi.fn<WorkspaceArchiveCheck["check"]>().mockRejectedValue("bad value")),
    ];
    const pluginWarnings = [
      pluginWarning,
      { code: "check_failed", message: 'Archive check "empty" failed.' },
      { code: "check_failed", message: 'Archive check "broken" failed.' },
    ];
    expect(await runArchiveChecks(checks, input, { signal })).toEqual([
      { code: "check_failed", message: "Inspection denied" },
      ...pluginWarnings,
    ]);
    expect(await runArchiveChecks(checks, input, { signal, skipBuiltInChecks: true })).toEqual(
      pluginWarnings,
    );
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(formatArchiveWarningsSummary([])).toBe("Workspace archive was blocked.");
    expect(formatArchiveWarningsSummary([pluginWarning])).toBe("Sync: Upload pending");
    expect(formatArchiveWarningsSummary([pluginWarning, dirty])).toBe(
      "Sync: Upload pending (+1 more warning)",
    );
    expect(formatArchiveWarningsSummary(pluginWarnings)).toBe(
      "Sync: Upload pending (+2 more warnings)",
    );
  });

  it("skips pre-cancelled checks and suppresses a cancelled plugin failure before any live-state read", async () => {
    const abort = new AbortController();
    const listAgents = vi.fn(() => [agent("busy", "one", { lifecycle: "running" })]);
    const wait = vi.fn<WorkspaceArchiveCheck["check"]>((_target, { signal }) =>
      waitForCancellation(signal),
    );
    const checks = [createRunningAgentsCheck({ listAgents }), plugin("hold", wait)];
    const pending = runArchiveChecks(checks, target, { signal: abort.signal });
    expect(wait).toHaveBeenCalledExactlyOnceWith(target, { signal: abort.signal });
    abort.abort(new Error("Undo"));
    await expect(pending).resolves.toEqual([]);
    expect(await runArchiveChecks(checks, target, { signal: abort.signal })).toEqual([]);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(listAgents).not.toHaveBeenCalled();
  });
});
