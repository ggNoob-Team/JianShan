import pino from "pino";
import { describe, expect, test, vi } from "vitest";
import { createStub } from "../../test-utils/class-mocks.js";
import type { ProviderAvailability } from "../../agent/agent-manager.js";
import {
  GLOBAL_PROVIDER_SNAPSHOT_KEY,
  type ProviderSnapshot,
  type ProviderSnapshotManager,
  type ProviderSnapshotTransition,
} from "../../agent/provider-snapshot-manager.js";
import type { AgentProvider, ProviderSnapshotEntry } from "../../agent/agent-sdk-types.js";
import type { SessionOutboundMessage } from "../../messages.js";
import {
  ProviderCatalogSession,
  type ProviderCatalogSessionHost,
} from "./provider-catalog-session.js";

const logger = pino({ level: "silent" });

type SnapshotChangeHandler = (transition: ProviderSnapshotTransition) => void;

function entry(provider: AgentProvider, overrides: Partial<ProviderSnapshotEntry> = {}) {
  return {
    provider,
    status: "ready",
    enabled: true,
    ...overrides,
  } satisfies ProviderSnapshotEntry;
}

function snapshot(
  entries: ProviderSnapshotEntry[],
  cwd = GLOBAL_PROVIDER_SNAPSHOT_KEY,
): ProviderSnapshot {
  return {
    cwd,
    records: entries.map((value) => ({
      entry: value,
      contentHash: `${value.provider}:${value.status}:${value.enabled}`,
    })),
  };
}

function iso(value: string | undefined): void {
  expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
}

interface HarnessOptions {
  entries?: ProviderSnapshotEntry[];
  host?: Partial<ProviderCatalogSessionHost>;
  manager?: {
    on?: (event: "change", handler: SnapshotChangeHandler) => unknown;
    off?: (event: "change", handler: SnapshotChangeHandler) => unknown;
    getProviderDiagnostic?: (
      provider: AgentProvider,
    ) => Promise<{ provider: string; diagnostic: string }>;
    installations?: {
      inspect: (provider: AgentProvider, options: { refresh?: boolean }) => Promise<unknown>;
      update: (provider: AgentProvider) => unknown;
      checkForUpdates: (
        provider: AgentProvider,
        options: { refresh?: boolean },
      ) => Promise<unknown>;
    };
    warmUpSnapshotForCwd?: (options: {
      cwd?: string;
      providers?: AgentProvider[];
    }) => Promise<void>;
  };
}

function makeHarness(options: HarnessOptions = {}) {
  const emitted: SessionOutboundMessage[] = [];
  let current = snapshot(options.entries ?? []);
  let changeHandler: SnapshotChangeHandler | null = null;
  const host: ProviderCatalogSessionHost = {
    emit: (message) => emitted.push(message),
    isProviderVisibleToClient: () => true,
    supportsCustomModeIcons: () => true,
    supportsCompactProviderSnapshots: () => false,
    supportsProviderSnapshotReferences: () => false,
    publishSnapshot: (project) => {
      const message = project();
      if (message) emitted.push(message);
    },
    listProviderAvailability: async () => [],
    listDraftControls: async () => ({ controls: [], options: {} }),
    ...options.host,
  };
  const manager = createStub<ProviderSnapshotManager>({
    getSnapshot: () => current,
    on:
      options.manager?.on ??
      ((_event: "change", handler: SnapshotChangeHandler) => {
        changeHandler = handler;
      }),
    off: options.manager?.off ?? (() => {}),
    warmUpSnapshotForCwd: options.manager?.warmUpSnapshotForCwd ?? (async () => {}),
    refreshSnapshotForCwd: async () => {},
    refreshSettingsSnapshot: async () => {},
    getProviderDiagnostic:
      options.manager?.getProviderDiagnostic ??
      (async (provider: AgentProvider) => ({ provider, diagnostic: "healthy" })),
    installations: {
      inspect: async () => null,
      update: async () => null,
      checkForUpdates: async () => null,
      ...options.manager?.installations,
    },
  });
  const session = new ProviderCatalogSession({
    host,
    providerSnapshotManager: manager,
    logger,
  });
  return {
    session,
    emitted,
    manager,
    setSnapshot(entries: ProviderSnapshotEntry[], cwd = GLOBAL_PROVIDER_SNAPSHOT_KEY) {
      current = snapshot(entries, cwd);
    },
    pushChange(next: ProviderSnapshot, previous = current) {
      if (!changeHandler) throw new Error("Provider catalog session is not observing");
      changeHandler({ previous, current: next });
    },
  };
}

describe("ProviderCatalogSession upstream Wave202", () => {
  test("starts once, publishes visible changes, and resumes after disposal", () => {
    const hidden = entry("hidden-provider");
    const visible = entry("visible-provider", { label: "Visible" });
    let subscriptions = 0;
    let removals = 0;
    const harness = makeHarness({
      host: { isProviderVisibleToClient: (provider) => provider === "visible-provider" },
      manager: {
        on: (_event: "change", handler: SnapshotChangeHandler) => {
          subscriptions += 1;
          harnessHandler = handler;
        },
        off: () => {
          removals += 1;
        },
      },
    });
    let harnessHandler: SnapshotChangeHandler | null = null;
    const push = (current: ProviderSnapshot, previous: ProviderSnapshot) => {
      if (!harnessHandler) throw new Error("Provider catalog session is not observing");
      harnessHandler({ previous, current });
    };

    harness.session.start();
    harness.session.start();
    expect(harness.session.isObserving).toBe(true);
    expect(subscriptions).toBe(1);

    push(snapshot([hidden]), snapshot([]));
    expect(harness.emitted).toEqual([]);
    push(snapshot([visible]), snapshot([hidden]));
    expect(harness.emitted).toHaveLength(1);
    const update = harness.emitted[0];
    if (update?.type !== "providers_snapshot_update") throw new Error("Expected snapshot update");
    expect(update.payload.entries).toEqual([visible]);

    harness.session.dispose();
    expect(harness.session.isObserving).toBe(false);
    expect(removals).toBe(1);
    push(snapshot([visible, hidden]), snapshot([visible]));
    expect(harness.emitted).toHaveLength(1);

    harness.session.start();
    expect(subscriptions).toBe(2);
    push(snapshot([visible, hidden]), snapshot([hidden]));
    expect(harness.emitted).toHaveLength(2);
  });

  test("lists selectable models and modes, reports provider failures, then recovers", async () => {
    const ready = entry("codex", {
      fetchedAt: "2026-12-30T12:00:00.000Z",
      models: [
        { provider: "codex", id: "selectable", label: "Selectable" },
        { provider: "codex", id: "legacy", label: "Legacy", isSelectable: false },
      ],
      modes: [
        { id: "default", label: "Default", icon: "Sparkles" },
        { id: "safe", label: "Safe", icon: "ShieldCheck" },
      ],
    });
    const warmUps = vi.fn(async () => {});
    const harness = makeHarness({ entries: [ready], manager: { warmUpSnapshotForCwd: warmUps } });

    await harness.session.handleListProviderModelsRequest({
      type: "list_provider_models_request",
      provider: "codex",
      requestId: "models-ready",
    });
    const models = harness.emitted.at(-1);
    if (models?.type !== "list_provider_models_response")
      throw new Error("Expected models response");
    expect(models.payload).toEqual({
      provider: "codex",
      models: [{ provider: "codex", id: "selectable", label: "Selectable" }],
      error: null,
      fetchedAt: ready.fetchedAt,
      requestId: "models-ready",
    });

    harness.setSnapshot([ready]);
    await harness.session.handleListProviderModesRequest({
      type: "list_provider_modes_request",
      provider: "codex",
      requestId: "modes-ready",
    });
    const modes = harness.emitted.at(-1);
    if (modes?.type !== "list_provider_modes_response") throw new Error("Expected modes response");
    expect(modes.payload).toEqual({
      provider: "codex",
      modes: ready.modes,
      error: null,
      fetchedAt: ready.fetchedAt,
      requestId: "modes-ready",
    });

    const disabled = entry("codex", { enabled: false });
    harness.setSnapshot([disabled]);
    await harness.session.handleListProviderModelsRequest({
      type: "list_provider_models_request",
      provider: "codex",
      requestId: "models-disabled",
    });
    const disabledResponse = harness.emitted.at(-1);
    if (disabledResponse?.type !== "list_provider_models_response") {
      throw new Error("Expected disabled models response");
    }
    expect(disabledResponse.payload.provider).toBe("codex");
    expect(disabledResponse.payload.error).toBe("Provider codex is disabled");
    expect(disabledResponse.payload.requestId).toBe("models-disabled");
    iso(disabledResponse.payload.fetchedAt);
    expect(warmUps).toHaveBeenCalledTimes(0);

    const failed = entry("codex", { status: "error", error: "catalog unavailable" });
    harness.setSnapshot([failed]);
    await harness.session.handleListProviderModesRequest({
      type: "list_provider_modes_request",
      provider: "codex",
      requestId: "modes-failed",
    });
    const failedResponse = harness.emitted.at(-1);
    if (failedResponse?.type !== "list_provider_modes_response") {
      throw new Error("Expected failed modes response");
    }
    expect(failedResponse.payload.error).toBe("catalog unavailable");
    expect(failedResponse.payload.requestId).toBe("modes-failed");
    iso(failedResponse.payload.fetchedAt);

    harness.setSnapshot([ready]);
    await harness.session.handleListProviderModesRequest({
      type: "list_provider_modes_request",
      provider: "codex",
      requestId: "modes-recovered",
    });
    const recovered = harness.emitted.at(-1);
    if (recovered?.type !== "list_provider_modes_response") {
      throw new Error("Expected recovered modes response");
    }
    expect(recovered.payload.error).toBeNull();
    expect(recovered.payload.modes).toEqual(ready.modes);
  });

  test("filters provider availability and recovers after a failed availability read", async () => {
    let fail = true;
    const all: ProviderAvailability[] = [
      { provider: "codex", available: true, error: null },
      { provider: "hidden", available: false, error: "missing" },
    ];
    const harness = makeHarness({
      host: {
        isProviderVisibleToClient: (provider) => provider === "codex",
        listProviderAvailability: async () => {
          if (fail) throw new Error("availability offline");
          return all;
        },
      },
    });

    await harness.session.handleListAvailableProvidersRequest({
      type: "list_available_providers_request",
      requestId: "availability-failed",
    });
    const failed = harness.emitted.at(-1);
    if (failed?.type !== "list_available_providers_response") {
      throw new Error("Expected availability failure response");
    }
    expect(failed.payload.providers).toEqual([]);
    expect(failed.payload.error).toBe("availability offline");
    expect(failed.payload.requestId).toBe("availability-failed");
    iso(failed.payload.fetchedAt);

    fail = false;
    await harness.session.handleListAvailableProvidersRequest({
      type: "list_available_providers_request",
      requestId: "availability-recovered",
    });
    const recovered = harness.emitted.at(-1);
    if (recovered?.type !== "list_available_providers_response") {
      throw new Error("Expected availability success response");
    }
    expect(recovered.payload.providers).toEqual([all[0]]);
    expect(recovered.payload.error).toBeNull();
    expect(recovered.payload.requestId).toBe("availability-recovered");
    iso(recovered.payload.fetchedAt);
  });

  test("recovers diagnostic and installation RPCs after collaborator failures", async () => {
    let diagnosticFail = true;
    let inspectFail = true;
    let updateFail = true;
    let checkFail = true;
    const harness = makeHarness({
      manager: {
        getProviderDiagnostic: async (provider) => {
          if (diagnosticFail) throw new Error("diagnostic offline");
          return { provider, diagnostic: "ready" };
        },
        installations: {
          inspect: async () => {
            if (inspectFail) throw new Error("inspect offline");
            return { inspection: { status: "installed", version: "1.2.3" }, canUpdate: true };
          },
          update: () => {
            if (updateFail) throw new Error("update offline");
            return {
              operation: {
                status: "succeeded",
                id: "update-1",
                startedAt: "2026-12-30T12:00:00.000Z",
                finishedAt: "2026-12-30T12:00:01.000Z",
              },
              output: [],
            };
          },
          checkForUpdates: async () => {
            if (checkFail) throw new Error("check offline");
            return { status: "current" };
          },
        },
      },
    });

    await harness.session.handleProviderDiagnosticRequest({
      type: "provider_diagnostic_request",
      provider: "codex",
      requestId: "diagnostic-failed",
    });
    const diagnosticFailure = harness.emitted.at(-1);
    if (diagnosticFailure?.type !== "rpc_error") throw new Error("Expected diagnostic rpc error");
    expect(diagnosticFailure.payload).toEqual({
      requestId: "diagnostic-failed",
      requestType: "provider_diagnostic_request",
      error: "Failed to get provider diagnostic: diagnostic offline",
      code: "provider_diagnostic_failed",
    });

    diagnosticFail = false;
    await harness.session.handleProviderDiagnosticRequest({
      type: "provider_diagnostic_request",
      provider: "codex",
      requestId: "diagnostic-recovered",
    });
    const diagnosticSuccess = harness.emitted.at(-1);
    if (diagnosticSuccess?.type !== "provider_diagnostic_response") {
      throw new Error("Expected diagnostic response");
    }
    expect(diagnosticSuccess.payload).toEqual({
      provider: "codex",
      diagnostic: "ready",
      requestId: "diagnostic-recovered",
    });

    await harness.session.handleInspectProviderInstallationRequest({
      type: "provider.installation.inspect.request",
      provider: "codex",
      requestId: "inspect-failed",
      refresh: true,
    });
    const inspectFailure = harness.emitted.at(-1);
    if (inspectFailure?.type !== "provider.installation.inspect.response") {
      throw new Error("Expected inspect failure response");
    }
    expect(inspectFailure.payload).toEqual({
      provider: "codex",
      installation: null,
      error: "inspect offline",
      requestId: "inspect-failed",
    });

    inspectFail = false;
    await harness.session.handleInspectProviderInstallationRequest({
      type: "provider.installation.inspect.request",
      provider: "codex",
      requestId: "inspect-recovered",
      refresh: false,
    });
    const inspectSuccess = harness.emitted.at(-1);
    if (inspectSuccess?.type !== "provider.installation.inspect.response") {
      throw new Error("Expected inspect success response");
    }
    expect(inspectSuccess.payload).toEqual({
      provider: "codex",
      installation: { inspection: { status: "installed", version: "1.2.3" }, canUpdate: true },
      error: null,
      requestId: "inspect-recovered",
    });

    await harness.session.handleUpdateProviderRequest({
      type: "provider.installation.update.request",
      provider: "codex",
      requestId: "update-failed",
    });
    const updateFailure = harness.emitted.at(-1);
    if (updateFailure?.type !== "provider.installation.update.response") {
      throw new Error("Expected update failure response");
    }
    expect(updateFailure.payload).toEqual({
      provider: "codex",
      update: null,
      error: "update offline",
      requestId: "update-failed",
    });

    updateFail = false;
    await harness.session.handleUpdateProviderRequest({
      type: "provider.installation.update.request",
      provider: "codex",
      requestId: "update-recovered",
    });
    const updateSuccess = harness.emitted.at(-1);
    if (updateSuccess?.type !== "provider.installation.update.response") {
      throw new Error("Expected update success response");
    }
    expect(updateSuccess.payload.update?.operation.status).toBe("succeeded");
    expect(updateSuccess.payload.error).toBeNull();
    expect(updateSuccess.payload.requestId).toBe("update-recovered");

    await harness.session.handleCheckProviderUpdatesRequest({
      type: "provider.installation.check_updates.request",
      provider: "codex",
      requestId: "check-failed",
      refresh: true,
    });
    const checkFailure = harness.emitted.at(-1);
    if (checkFailure?.type !== "provider.installation.check_updates.response") {
      throw new Error("Expected check failure response");
    }
    expect(checkFailure.payload).toEqual({
      provider: "codex",
      updateCheck: null,
      error: "check offline",
      requestId: "check-failed",
    });

    checkFail = false;
    await harness.session.handleCheckProviderUpdatesRequest({
      type: "provider.installation.check_updates.request",
      provider: "codex",
      requestId: "check-recovered",
      refresh: false,
    });
    const checkSuccess = harness.emitted.at(-1);
    if (checkSuccess?.type !== "provider.installation.check_updates.response") {
      throw new Error("Expected check success response");
    }
    expect(checkSuccess.payload).toEqual({
      provider: "codex",
      updateCheck: { status: "current" },
      error: null,
      requestId: "check-recovered",
    });
  });
});
