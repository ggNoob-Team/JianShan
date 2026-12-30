import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { PluginRegistryIdentity, PublishedPlugin } from "@getpaseo/protocol/plugin-registry";

import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { listRegistryPlugins, resolveRegistryPlugin } from "./managed-source/registry.js";
import {
  isNpmSource,
  isSameNpmArtifact,
  readNpmArtifact,
  type NpmArtifact,
} from "./managed-source/npm.js";

const homes: string[] = [];

function pluginListing(): PublishedPlugin {
  return {
    id: "acme/example",
    name: "Example",
    description: "Synthetic plugin",
    categories: ["testing"],
    author: { github: "acme" },
    repository: { url: "https://example.invalid/acme/example", commit: "a".repeat(40) },
    artifact: {
      kind: "npm",
      package: "@acme/example",
      version: "1.2.3",
      resolved: "https://registry.invalid/acme-example.tgz",
      integrity:
        "sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==",
    },
    media: [],
    submittedAt: "2026-12-30T00:00:00.000Z",
    reviewedAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
    publishedAt: "2026-12-30T00:00:00.000Z",
  };
}

function npmArtifact(): NpmArtifact {
  return {
    version: "1.2.3",
    resolved: "https://registry.invalid/acme-example.tgz",
    integrity:
      "sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==",
  };
}

async function createHome(): Promise<string> {
  const home = await createTempDir("paseo-managed-source-wave247-", { cleanup: "manual" });
  homes.push(home);
  return home;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const home of homes.splice(0).toReversed()) await removeTempDir(home);
});

describe("managed source registry and npm boundaries", () => {
  test("filters invalid listings and preserves registry request headers", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          schemaVersion: 1,
          registry: { name: "Synthetic", url: "https://registry.invalid" },
          categories: [],
          featured: [],
          generatedAt: "2026-12-30T00:00:00.000Z",
          plugins: [pluginListing(), { id: "invalid" }],
        }),
        { status: 200 },
      ),
    );

    await expect(
      listRegistryPlugins({
        defaultUrl: "https://registry.invalid/",
        registries: { "registry.invalid": { authorization: "Bearer synthetic" } },
      }),
    ).resolves.toMatchObject({ plugins: [pluginListing()] });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://registry.invalid/index.json",
      expect.objectContaining({
        headers: { Authorization: "Bearer synthetic" },
        redirect: "error",
      }),
    );
  });

  test("resolves registry artifacts and reports HTTP, identity, and transport failures", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const identity: PluginRegistryIdentity = {
      url: "https://registry.invalid/",
      id: "acme/example",
    };
    const artifact = pluginListing().artifact;
    if (artifact.kind !== "npm") throw new Error("expected synthetic npm artifact");
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ id: identity.id, artifact }), { status: 200 }),
    );

    await expect(resolveRegistryPlugin(identity, {}, true)).resolves.toEqual({
      input: { source: "npm:@acme/example@1.2.3" },
      target: {
        kind: "npm",
        version: artifact.version,
        resolved: artifact.resolved,
        integrity: artifact.integrity,
      },
      artifact,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://registry.invalid/plugins/acme/example.json",
      expect.objectContaining({ headers: { "X-Paseo-Install": "1" } }),
    );

    fetchMock.mockResolvedValueOnce(new Response("missing", { status: 404 }));
    await expect(resolveRegistryPlugin(identity, {}, false)).rejects.toThrow(
      "Plugin acme/example was not found in registry registry.invalid",
    );
    fetchMock.mockRejectedValueOnce(new Error("synthetic network failure"));
    await expect(resolveRegistryPlugin(identity, {}, false)).rejects.toThrow(
      "Could not reach plugin registry https://registry.invalid/plugins/acme/example.json",
    );
  });

  test("reads npm acquisition artifacts and rejects mismatches without invoking npm", async () => {
    const home = await createHome();
    const packageName = "@acme/example";
    const packageRoot = join(home, "node_modules", "@acme", "example");
    await mkdir(packageRoot, { recursive: true });
    await writeFile(
      join(home, "package.json"),
      JSON.stringify({ dependencies: { [packageName]: "1.2.3" } }),
    );
    await writeFile(
      join(home, "package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { [packageName]: "1.2.3" } },
          [`node_modules/${packageName}`]: npmArtifact(),
        },
      }),
    );
    await writeFile(
      join(packageRoot, "package.json"),
      JSON.stringify({ name: packageName, version: "1.2.3" }),
    );

    await expect(readNpmArtifact(home, packageName)).resolves.toEqual(npmArtifact());
    expect(isNpmSource("npm:@acme/example@1.2.3")).toBe(true);
    expect(isNpmSource("@acme/example@latest")).toBe(true);
    expect(isNpmSource("npm:@acme/example@ bad")).toBe(true);
    expect(isNpmSource("../not-a-package")).toBe(false);
    expect(isSameNpmArtifact({ installed: npmArtifact(), target: npmArtifact() })).toBe(true);
    expect(
      isSameNpmArtifact({
        installed: npmArtifact(),
        target: { ...npmArtifact(), version: "1.2.4" },
      }),
    ).toBe(false);
    await writeFile(
      join(packageRoot, "package.json"),
      JSON.stringify({ name: packageName, version: "9.9.9" }),
    );
    await expect(readNpmArtifact(home, packageName)).rejects.toThrow(
      "Installed npm package does not match its acquisition artifacts",
    );
  });
});
