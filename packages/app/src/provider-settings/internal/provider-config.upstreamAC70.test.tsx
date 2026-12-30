/** @vitest-environment jsdom */

import { act, renderHook, waitFor } from "@testing-library/react";
import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AcpProviderCatalogItem } from "@/hooks/use-acp-provider-catalog";

interface DeferredPatch {
  resolve: (config: MutableDaemonConfig | undefined) => void;
  reject: (error: Error) => void;
}

const mocks = vi.hoisted(() => ({
  alert: vi.fn(),
  confirmDialog: vi.fn<() => Promise<boolean>>(),
  config: null as MutableDaemonConfig | null,
  entries: undefined as ProviderSnapshotEntry[] | undefined,
  patchConfig:
    vi.fn<(patch: MutableDaemonConfigPatch) => Promise<MutableDaemonConfig | undefined>>(),
  refresh: vi.fn(async (_providers?: string[]) => undefined),
  toast: { error: vi.fn() },
  supportsProviderRemoval: true,
  sessionState: { sessions: {} },
}));

vi.mock("react-native", () => ({ Alert: { alert: mocks.alert } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { name?: string }) => (values?.name ? `${key}:${values.name}` : key),
  }),
}));
vi.mock("@/contexts/toast-api-context", () => ({ useToast: () => mocks.toast }));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: mocks.config, patchConfig: mocks.patchConfig }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: mocks.entries, refresh: mocks.refresh }),
}));
vi.mock("@/runtime/host-features", () => ({
  selectHostFeature: () => false,
  useHostFeature: () => mocks.supportsProviderRemoval,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: { getState: () => mocks.sessionState },
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));

import { useProviderConfigActions } from "./provider-config";

const SERVER_ID = "server-upstream-ac70";
const PROVIDER_ID = "custom-acp";

function configWithProvider(): MutableDaemonConfig {
  return {
    mcp: { injectIntoAgents: false },
    browserTools: { enabled: false },
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
    providers: {
      [PROVIDER_ID]: { extends: "acp", label: "Custom ACP" },
    },
  };
}

function providerEntry(): ProviderSnapshotEntry {
  return {
    provider: PROVIDER_ID,
    status: "ready",
    enabled: true,
    source: "custom",
    label: "Custom ACP",
  };
}

function catalogEntry(): AcpProviderCatalogItem {
  return {
    id: "amp-acp",
    title: "Amp",
    description: "Amp ACP test provider",
    version: "test",
    iconSvg: null,
    installLink: "https://example.test/amp-acp",
    command: ["amp-acp"],
  };
}

function deferredPatch(): DeferredPatch {
  let resolve!: DeferredPatch["resolve"];
  let reject!: DeferredPatch["reject"];
  const promise = new Promise<MutableDaemonConfig | undefined>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  mocks.patchConfig.mockReturnValueOnce(promise);
  return { resolve, reject };
}

function resetMocks() {
  mocks.alert.mockReset();
  mocks.confirmDialog.mockReset();
  mocks.config = configWithProvider();
  mocks.entries = [providerEntry()];
  mocks.patchConfig.mockReset();
  mocks.patchConfig.mockResolvedValue(undefined);
  mocks.refresh.mockReset();
  mocks.refresh.mockResolvedValue(undefined);
  mocks.toast.error.mockReset();
  mocks.supportsProviderRemoval = true;
  mocks.sessionState = { sessions: {} };
}

beforeEach(() => {
  resetMocks();
});

describe("useProviderConfigActions upstream AC70", () => {
  it("patches an enabled flag and clears its pending state after success", async () => {
    const pending = deferredPatch();
    const { result } = renderHook(() => useProviderConfigActions(SERVER_ID));

    act(() => {
      result.current.setEnabled(PROVIDER_ID, false);
    });
    expect(result.current.togglingProviderId).toBe(PROVIDER_ID);
    expect(mocks.patchConfig).toHaveBeenCalledWith({
      providers: { [PROVIDER_ID]: { enabled: false } },
    });

    await act(async () => {
      pending.resolve(configWithProvider());
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.togglingProviderId).toBeNull());
    expect(mocks.alert).not.toHaveBeenCalled();
  });

  it("keeps the enabled operation recoverable after a failed patch", async () => {
    const first = deferredPatch();
    const { result } = renderHook(() => useProviderConfigActions(SERVER_ID));

    act(() => {
      result.current.setEnabled(PROVIDER_ID, false);
    });
    await act(async () => {
      first.reject(new Error("config write failed"));
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.togglingProviderId).toBeNull());
    expect(mocks.alert).toHaveBeenCalledWith(
      "settings.providers.updateErrorTitle",
      "config write failed",
    );

    mocks.patchConfig.mockResolvedValueOnce(configWithProvider());
    act(() => {
      result.current.setEnabled(PROVIDER_ID, true);
    });
    expect(result.current.togglingProviderId).toBe(PROVIDER_ID);
    await waitFor(() => expect(result.current.togglingProviderId).toBeNull());
    expect(mocks.patchConfig).toHaveBeenLastCalledWith({
      providers: { [PROVIDER_ID]: { enabled: true } },
    });
  });

  it("removes a confirmed provider and clears the removing state after the config write", async () => {
    mocks.confirmDialog.mockResolvedValue(true);
    const removal = deferredPatch();
    const { result, rerender } = renderHook(() => useProviderConfigActions(SERVER_ID));

    let removePromise: Promise<boolean> | null = null;
    act(() => {
      removePromise = result.current.remove(providerEntry(), "Custom ACP");
    });
    if (removePromise === null) throw new Error("Expected remove promise");
    await waitFor(() => expect(result.current.removing).toEqual(providerEntry()));
    expect(mocks.confirmDialog).toHaveBeenCalledWith({
      title: "settings.providers.remove.confirmTitle:Custom ACP",
      message: "settings.providers.remove.confirmMessage",
      confirmLabel: "settings.providers.remove.confirm",
      destructive: true,
    });
    expect(mocks.patchConfig).toHaveBeenCalledWith({ removeProviders: [PROVIDER_ID] });

    await act(async () => {
      removal.resolve(configWithProvider());
      await Promise.resolve();
    });
    await expect(removePromise).resolves.toBe(true);
    expect(result.current.removing).toBeNull();

    mocks.entries = [];
    rerender();
    await waitFor(() => expect(result.current.removing).toBeNull());
  });

  it("reports removal failure and succeeds on a later retry", async () => {
    mocks.confirmDialog.mockResolvedValue(true);
    const first = deferredPatch();
    const { result } = renderHook(() => useProviderConfigActions(SERVER_ID));

    let firstPromise: Promise<boolean> | null = null;
    act(() => {
      firstPromise = result.current.remove(providerEntry(), "Custom ACP");
    });
    if (firstPromise === null) throw new Error("Expected first removal promise");
    await act(async () => {
      first.reject(new Error("remove failed"));
      await Promise.resolve();
    });
    await expect(firstPromise).resolves.toBe(false);
    expect(result.current.removing).toBeNull();
    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(mocks.alert).toHaveBeenCalledWith(
      "settings.providers.remove.errorTitle",
      "remove failed",
    );

    mocks.patchConfig.mockResolvedValueOnce(configWithProvider());
    await expect(result.current.remove(providerEntry(), "Custom ACP")).resolves.toBe(true);
    expect(mocks.patchConfig).toHaveBeenLastCalledWith({ removeProviders: [PROVIDER_ID] });
  });

  it("adds a catalog provider and refreshes its snapshot, then recovers after a failed add", async () => {
    const entry = catalogEntry();
    const first = deferredPatch();
    const { result } = renderHook(() => useProviderConfigActions(SERVER_ID));

    let firstPromise: Promise<boolean> | null = null;
    act(() => {
      firstPromise = result.current.add(entry);
    });
    if (firstPromise === null) throw new Error("Expected first add promise");
    expect(result.current.addingProviderId).toBe(entry.id);
    expect(mocks.patchConfig).toHaveBeenCalledWith({
      providers: {
        [entry.id]: {
          extends: "acp",
          label: entry.title,
          description: entry.description,
          command: ["amp-acp"],
          env: {},
        },
      },
    });
    await act(async () => {
      first.reject(new Error("add failed"));
      await Promise.resolve();
    });
    await expect(firstPromise).resolves.toBe(false);
    await waitFor(() => expect(result.current.addingProviderId).toBeNull());
    expect(mocks.toast.error).toHaveBeenCalledWith("add failed");

    mocks.patchConfig.mockResolvedValueOnce(configWithProvider());
    await expect(result.current.add(entry)).resolves.toBe(true);
    expect(mocks.refresh).toHaveBeenCalledWith([entry.id]);
    await waitFor(() => expect(result.current.addingProviderId).toBeNull());
  });
});
