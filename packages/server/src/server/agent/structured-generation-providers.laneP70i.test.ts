import { describe, expect, test } from "vitest";
import { resolveStructuredGenerationProviders } from "./structured-generation-providers.js";
import type { ProviderSnapshotEntry } from "./agent-sdk-types.js";

class ProviderSnapshots {
  readonly calls: Array<{ cwd?: string; wait?: boolean }> = [];

  constructor(private readonly entries: ProviderSnapshotEntry[]) {}

  async listProviders(
    input: { cwd?: string; wait?: boolean } = {},
  ): Promise<ProviderSnapshotEntry[]> {
    this.calls.push({ cwd: input.cwd, wait: input.wait });
    return this.entries;
  }
}

describe("structured generation provider candidates", () => {
  test("orders a preferred request model before configured candidates and removes duplicates", async () => {
    const snapshots = new ProviderSnapshots([
      {
        provider: "work-claude",
        status: "ready",
        enabled: true,
        models: [
          { provider: "work-claude", id: "claude-haiku-2026", label: "Haiku", isDefault: true },
        ],
      },
      {
        provider: "work-codex",
        status: "ready",
        enabled: true,
        models: [
          { provider: "work-codex", id: "gpt-5.4-mini-2026", label: "Mini", isDefault: true },
        ],
      },
    ]);

    const result = await resolveStructuredGenerationProviders({
      cwd: "/tmp/offline-repo",
      providerSnapshotManager: snapshots,
      preferredSelection: {
        provider: "work-codex",
        model: "gpt-5.4-mini-2026",
        thinkingOptionId: "high",
      },
      daemonConfig: {
        metadataGeneration: {
          providers: [
            { provider: "work-codex", model: "gpt-5.4-mini-2026" },
            { provider: "work-claude", model: "claude-haiku-2026" },
            { provider: "work-codex", model: "gpt-5.4-mini-2026" },
          ],
        },
      },
    });

    expect(result).toEqual([
      { provider: "work-codex", model: "gpt-5.4-mini-2026", thinkingOptionId: "high" },
      { provider: "work-codex", model: "gpt-5.4-mini-2026" },
      { provider: "work-claude", model: "claude-haiku-2026" },
    ]);
    expect(snapshots.calls).toEqual([{ cwd: "/tmp/offline-repo", wait: true }]);
  });

  test("keeps explicit configured candidates when the selected provider is disabled or absent", async () => {
    const snapshots = new ProviderSnapshots([
      {
        provider: "disabled-provider",
        status: "ready",
        enabled: false,
        models: [{ provider: "disabled-provider", id: "hidden-model", label: "Hidden" }],
      },
      {
        provider: "broken-provider",
        status: "error",
        enabled: true,
        error: "offline",
      },
    ]);

    const result = await resolveStructuredGenerationProviders({
      cwd: "/tmp/offline-repo",
      providerSnapshotManager: snapshots,
      daemonConfig: {
        metadataGeneration: {
          providers: [
            { provider: "disabled-provider", model: "configured-hidden" },
            { provider: "broken-provider", model: "configured-broken", thinkingOptionId: "low" },
          ],
        },
      },
      currentSelection: {
        provider: "missing-provider",
        model: "selected-model",
        thinkingOptionId: "medium",
      },
    });

    expect(result).toEqual([
      { provider: "disabled-provider", model: "configured-hidden" },
      { provider: "broken-provider", model: "configured-broken", thinkingOptionId: "low" },
    ]);
  });
});
