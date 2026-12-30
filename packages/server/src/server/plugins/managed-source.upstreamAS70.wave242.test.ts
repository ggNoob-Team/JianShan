import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { afterEach, describe, expect, test } from "vitest";

import { ManagedPluginSources, type ManagedPluginRecord } from "./managed-source.js";

const homes: string[] = [];
const VERSION_ID = "12345678-1234-4123-8123-123456789abc";

async function createHome(): Promise<string> {
  const home = await createTempDir("paseo-managed-source-upstream-as-wave242-", {
    cleanup: "manual",
  });
  homes.push(home);
  return home;
}

function syntheticGitRecord(): ManagedPluginRecord {
  return { kind: "git", remote: "https://example.invalid/synthetic/plugin.git" };
}

function configuredCheckout(home: string, pluginId: string): string {
  return `${home}/plugins/${pluginId}/${VERSION_ID}/checkout`;
}

afterEach(async () => {
  for (const home of homes.splice(0).toReversed()) await removeTempDir(home);
});

describe("managed plugin source registry persistence", () => {
  test("persists records and reconstructs source identity after a fresh registry instance", async () => {
    const home = await createHome();
    const pluginId = "wave242-plugin";
    const configuredPath = configuredCheckout(home, pluginId);
    const first = new ManagedPluginSources(home);
    first.commit(pluginId, syntheticGitRecord());

    const reopened = new ManagedPluginSources(home);
    await expect(reopened.describe(pluginId, configuredPath)).resolves.toEqual({
      identity: {
        kind: "git",
        remote: "https://example.invalid/synthetic/plugin.git",
        pluginPath: ".",
      },
    });
    await expect(
      reopened.describe("unregistered-plugin", "/synthetic/local/plugin"),
    ).resolves.toEqual({
      identity: { kind: "directory", path: "/synthetic/local/plugin" },
    });
  });

  test("rejects an invalid record without poisoning a later valid commit", async () => {
    const home = await createHome();
    const sources = new ManagedPluginSources(home);

    expect(() => sources.commit("wave242-invalid", { kind: "git", remote: "" })).toThrow();
    sources.commit("wave242-valid", { kind: "npm" });

    const reopened = new ManagedPluginSources(home);
    await expect(
      reopened.describe(
        "wave242-valid",
        `${home}/plugins/wave242-valid/${VERSION_ID}/node_modules/pkg`,
      ),
    ).resolves.toEqual({
      identity: { kind: "npm", packageName: "pkg", pluginPath: "." },
    });
  });

  test("removes an installed record idempotently and leaves other registrations intact", async () => {
    const home = await createHome();
    const sources = new ManagedPluginSources(home);
    sources.commit("wave242-remove", syntheticGitRecord());
    sources.commit("wave242-keep", syntheticGitRecord());

    await sources.remove("wave242-remove");
    await sources.remove("wave242-remove");

    const reopened = new ManagedPluginSources(home);
    await expect(
      reopened.describe("wave242-remove", configuredCheckout(home, "wave242-remove")),
    ).resolves.toEqual({
      identity: {
        kind: "directory",
        path: configuredCheckout(home, "wave242-remove"),
      },
    });
    await expect(
      reopened.describe("wave242-keep", configuredCheckout(home, "wave242-keep")),
    ).resolves.toEqual({
      identity: {
        kind: "git",
        remote: "https://example.invalid/synthetic/plugin.git",
        pluginPath: ".",
      },
    });
  });
});
