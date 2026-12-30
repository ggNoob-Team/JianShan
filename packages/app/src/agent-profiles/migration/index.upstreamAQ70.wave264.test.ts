import { describe, expect, test } from "vitest";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { LegacyFavoriteMigrationHost, LegacyFavoriteMigrationStorage } from ".";
import { LegacyFavoriteProfileMigration } from ".";

const PREFERENCES_KEY = "@paseo:create-agent-preferences";

class MemoryStorage implements LegacyFavoriteMigrationStorage {
  private readonly values = new Map<string, string>();

  constructor(initial: Record<string, unknown> = {}) {
    for (const [key, value] of Object.entries(initial)) this.values.set(key, JSON.stringify(value));
  }

  async getItem(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
  async setItem(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }
  async removeItem(key: string): Promise<void> {
    this.values.delete(key);
  }
}

class MemoryHost implements LegacyFavoriteMigrationHost {
  readonly patches: AgentProfile[][] = [];
  private readonly profiles: AgentProfile[];
  private releaseConfig: (() => void) | null = null;
  readonly configReady: Promise<void>;
  configReads = 0;

  constructor(profiles: AgentProfile[] = []) {
    this.profiles = profiles;
    this.configReady = new Promise<void>((resolve) => {
      this.releaseConfig = resolve;
    });
  }

  getLastServerInfoMessage() {
    return { features: { agentProfiles: true, agentConfigApply: true } };
  }
  async getDaemonConfig() {
    this.configReads += 1;
    await this.configReady;
    return { config: { agentProfiles: this.profiles } };
  }
  async patchDaemonConfig(patch: { agentProfiles: AgentProfile[] }) {
    this.patches.push(patch.agentProfiles);
    return { config: { agentProfiles: patch.agentProfiles } };
  }
  async getProvidersSnapshot(): Promise<{ entries: ProviderSnapshotEntry[] }> {
    return {
      entries: [
        {
          provider: "claude",
          status: "ready",
          enabled: true,
          label: "Claude Code",
          models: [{ provider: "claude", id: "opus", label: "Opus" }],
        },
      ],
    };
  }
  release(): void {
    this.releaseConfig?.();
    this.releaseConfig = null;
  }
}

function storageWithFavorite(): MemoryStorage {
  return new MemoryStorage({
    [PREFERENCES_KEY]: {
      favoriteModels: [{ provider: "claude", modelId: "opus" }],
    },
  });
}

describe("LegacyFavoriteProfileMigration upstream AQ70 Wave264", () => {
  test("deduplicates concurrent same-host calls and writes one completion marker", async () => {
    const storage = storageWithFavorite();
    const migration = new LegacyFavoriteProfileMigration(storage);
    const host = new MemoryHost();
    const first = migration.migrateHost("host-a", host);
    const second = migration.migrateHost("host-a", host);
    expect(second).toBe(first);
    host.release();
    await Promise.all([first, second]);
    expect(host.configReads).toBe(1);
    expect(host.patches).toHaveLength(1);
    const before = host.patches.length;
    await migration.migrateHost("host-a", host);
    expect(host.patches).toHaveLength(before);
  });

  test("keeps completion markers isolated per host while retaining existing profile history", async () => {
    const storage = storageWithFavorite();
    const migration = new LegacyFavoriteProfileMigration(storage);
    const existing: AgentProfile = {
      id: "existing",
      name: "Opus",
      provider: "claude",
      model: "opus",
      modeId: "plan",
    };
    const firstHost = new MemoryHost([existing]);
    firstHost.release();
    await migration.migrateHost("host-a", firstHost);
    const secondHost = new MemoryHost([existing]);
    secondHost.release();
    await migration.migrateHost("host-b", secondHost);

    expect(firstHost.patches).toEqual([]);
    expect(secondHost.patches).toEqual([]);
    await expect(
      storage.getItem("@paseo:legacy-favorites-to-agent-profiles:v1:host-a"),
    ).resolves.toBe("1");
    await expect(
      storage.getItem("@paseo:legacy-favorites-to-agent-profiles:v1:host-b"),
    ).resolves.toBe("1");
  });

  test("recovers after an unsupported host and later migrates with catalog labels", async () => {
    const storage = storageWithFavorite();
    const migration = new LegacyFavoriteProfileMigration(storage);
    const unsupported: LegacyFavoriteMigrationHost = {
      getLastServerInfoMessage: () => ({ features: { agentProfiles: false } }),
      getDaemonConfig: async () => ({ config: {} }),
      patchDaemonConfig: async () => ({ config: {} }),
      getProvidersSnapshot: async () => ({ entries: [] }),
    };
    await migration.migrateHost("host-a", unsupported);
    const supported = new MemoryHost();
    supported.release();
    await migration.migrateHost("host-a", supported);

    expect(supported.patches).toEqual([
      [{ id: "legacy_favorite:claude:opus", name: "Opus", provider: "claude", model: "opus" }],
    ]);
  });
});
