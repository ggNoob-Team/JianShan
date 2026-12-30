import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { assertPathExists, findPackageRootFromResolvedPath } from "./package-paths.js";

describe("desktop package path resolution", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(
      directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
    );
  });

  it("walks through malformed metadata until it finds the named package root", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-package-paths-"));
    directories.push(root);
    const nested = path.join(root, "dist", "nested");
    await mkdir(nested, { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "target-package" }));
    await writeFile(path.join(root, "dist", "package.json"), "not json");
    await writeFile(path.join(nested, "entry.js"), "export {};");

    expect(
      findPackageRootFromResolvedPath({
        resolvedPath: path.join(nested, "entry.js"),
        packageName: "target-package",
      }),
    ).toEqual({ root });
  });

  it("reports a labeled error for a missing required path", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-package-paths-"));
    directories.push(root);
    const missingPath = path.join(root, "missing.js");

    expect(() => assertPathExists({ label: "CLI entrypoint", filePath: missingPath })).toThrow(
      `CLI entrypoint is missing at ${missingPath}`,
    );
  });
});
