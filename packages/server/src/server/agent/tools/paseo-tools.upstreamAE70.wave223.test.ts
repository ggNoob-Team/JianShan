import pino from "pino";
import { describe, expect, test, vi } from "vitest";
import { createTestProjectConfigStore } from "../../../test-utils/project-config-store.js";
import { createStub } from "../../test-utils/class-mocks.js";
import type { AgentManager } from "../agent-manager.js";
import type { AgentStorage } from "../agent-storage.js";
import type { AgentModelDefinition, ProviderSnapshotEntry } from "../agent-sdk-types.js";
import type { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import type { DaemonConfigStore } from "../../daemon-config-store.js";
import { createPaseoToolCatalog, type PaseoToolHostDependencies } from "./paseo-tools.js";

const logger = pino({ level: "silent" });
const provider = "codex";
const models: AgentModelDefinition[] = [
  { provider, id: "gpt-5.4", label: "GPT 5.4" },
  { provider, id: "gpt-5.3", label: "GPT 5.3", isSelectable: false },
];
const readyProvider: ProviderSnapshotEntry = {
  provider,
  status: "ready",
  enabled: true,
  label: "Codex",
  description: "Codex provider",
  modes: [{ id: "plan", label: "Plan" }],
  models,
};

function makeCatalog(
  options: {
    providerEntry?: ProviderSnapshotEntry;
    profiles?: Array<Record<string, unknown>>;
    listProviders?: () => Promise<ProviderSnapshotEntry[]>;
    listModels?: () => Promise<AgentModelDefinition[]>;
    getProvider?: () => Promise<ProviderSnapshotEntry>;
  } = {},
) {
  const agentManager = createStub<AgentManager>({
    listDraftControls: async () => ({ controls: [], options: {} }),
  });
  const agentStorage = createStub<AgentStorage>({});
  const currentProvider = options.providerEntry ?? readyProvider;
  const providerSnapshotManager = createStub<ProviderSnapshotManager>({
    listProviders: options.listProviders ?? (async () => [currentProvider]),
    listModels: options.listModels ?? (async () => models),
    getProvider: options.getProvider ?? (async () => currentProvider),
  });
  const daemonConfigStore = createStub<DaemonConfigStore>({
    get: () => ({ agentProfiles: options.profiles ?? [] }),
  });
  const dependencies: PaseoToolHostDependencies = {
    logger,
    agentManager,
    agentStorage,
    providerSnapshotManager,
    daemonConfigStore,
    projectConfigStore: createTestProjectConfigStore(),
  };
  return createPaseoToolCatalog(dependencies);
}

describe("Paseo tool catalog upstream Wave223", () => {
  test("dispatches provider and model listings with exact public summaries after transient failures", async () => {
    let providersFail = true;
    let modelsFail = true;
    const catalog = makeCatalog({
      listProviders: async () => {
        if (providersFail) throw new Error("provider inventory unavailable");
        return [readyProvider];
      },
      listModels: async () => {
        if (modelsFail) throw new Error("model inventory unavailable");
        return models;
      },
    });

    await expect(catalog.executeTool("list_providers", {})).rejects.toThrow(
      "provider inventory unavailable",
    );
    providersFail = false;
    await expect(catalog.executeTool("list_providers", {})).resolves.toEqual({
      content: [],
      structuredContent: {
        providers: [
          {
            id: provider,
            label: "Codex",
            description: "Codex provider",
            enabled: true,
            modes: [{ id: "plan", label: "Plan" }],
            status: "available",
          },
        ],
      },
    });

    await expect(catalog.executeTool("list_models", { provider })).rejects.toThrow(
      "model inventory unavailable",
    );
    modelsFail = false;
    await expect(catalog.executeTool("list_models", { provider })).resolves.toEqual({
      content: [],
      structuredContent: { provider, models },
    });
  });

  test("lists configured profiles without leaking configuration and returns an empty catalog when absent", async () => {
    const profile = {
      id: "review",
      name: "Review",
      provider,
      model: "gpt-5.4",
      modeId: "plan",
      notes: "Review changes",
    };
    const withProfile = makeCatalog({ profiles: [profile] });
    await expect(withProfile.executeTool("list_profiles", {})).resolves.toEqual({
      content: [],
      structuredContent: { profiles: [profile] },
    });

    const empty = makeCatalog();
    await expect(empty.executeTool("list_profiles", {})).resolves.toEqual({
      content: [],
      structuredContent: { profiles: [] },
    });
  });

  test("inspects a provider/model pair, rejects an unavailable provider, and recovers on retry", async () => {
    let current: ProviderSnapshotEntry = {
      provider,
      status: "error",
      enabled: true,
      error: "provider probe failed",
      modes: [],
    };
    const getProvider = vi.fn(async () => current);
    const catalog = makeCatalog({ getProvider });

    await expect(
      catalog.executeTool("inspect_provider", {
        provider: `${provider}/gpt-5.4`,
        cwd: "/synthetic/repository",
      }),
    ).rejects.toThrow("provider probe failed");
    expect(getProvider).toHaveBeenCalledWith({
      cwd: "/synthetic/repository",
      provider,
      wait: true,
    });

    current = readyProvider;
    await expect(
      catalog.executeTool("inspect_provider", {
        provider: `${provider}/gpt-5.4`,
        cwd: "/synthetic/repository",
        settings: { modeId: "plan" },
      }),
    ).resolves.toEqual({
      content: [],
      structuredContent: {
        provider,
        label: "Codex",
        description: "Codex provider",
        enabled: true,
        status: "available",
        modes: [{ id: "plan", label: "Plan" }],
        selectedModel: "gpt-5.4",
        features: [],
      },
    });
  });

  test("keeps the dispatcher contract strict for unknown tools and invalid provider input", async () => {
    const catalog = makeCatalog();

    await expect(catalog.executeTool("not_a_real_paseo_tool", {})).rejects.toThrow(
      "Paseo tool not found: not_a_real_paseo_tool",
    );
    await expect(catalog.executeTool("list_models", {})).rejects.toThrow();
    await expect(
      catalog.executeTool("list_models", { provider: "codex", extra: true }),
    ).resolves.toEqual({
      content: [],
      structuredContent: { provider, models },
    });
  });
});
