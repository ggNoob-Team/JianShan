import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { searchDirectoryEntries } from "./directory-suggestions.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

describe("directory suggestions lane B70h", () => {
  test("recovers from missing roots and preserves explicit path browsing", async () => {
    const root = await createTempDir("paseo-directory-suggestions-b70h-");
    roots.push(root);
    await mkdir(path.join(root, "src", "components"), { recursive: true });
    await writeFile(path.join(root, "src", "components", "MessageCard.tsx"), "card");
    await writeFile(path.join(root, "src", "components", "MessageList.tsx"), "list");

    await expect(
      searchDirectoryEntries({
        root: path.join(root, "missing"),
        query: "message",
        pathFormat: "relative",
        includeFiles: true,
        includeDirectories: true,
      }),
    ).resolves.toEqual([]);
    await expect(
      searchDirectoryEntries({
        root,
        query: "src/components/Message",
        pathFormat: "relative",
        pathQueryPolicy: "slashes",
        includeFiles: true,
        includeDirectories: false,
      }),
    ).resolves.toEqual([
      { path: "src/components/MessageCard.tsx", kind: "file" },
      { path: "src/components/MessageList.tsx", kind: "file" },
    ]);
  });

  test("honors Git ignored paths, hidden traversal, depth, and result limits", async () => {
    const root = await createTempDir("paseo-directory-suggestions-git-b70h-");
    roots.push(root);
    execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
    await writeFile(path.join(root, ".gitignore"), "generated/\n");
    await mkdir(path.join(root, "generated", "needle"), { recursive: true });
    await writeFile(path.join(root, "generated", "needle", "ignored.txt"), "ignored");
    await mkdir(path.join(root, "visible", "needle"), { recursive: true });
    await writeFile(path.join(root, "visible", "needle", "one.txt"), "one");
    await mkdir(path.join(root, ".hidden", "needle"), { recursive: true });
    await writeFile(path.join(root, ".hidden", "needle", "hidden.txt"), "hidden");

    await expect(
      searchDirectoryEntries({
        root,
        query: "needle",
        pathFormat: "relative",
        includeFiles: false,
        includeDirectories: true,
        respectGitIgnore: true,
        maxDepth: 4,
        limit: 1,
      }),
    ).resolves.toEqual([{ path: "visible/needle", kind: "directory" }]);
    await expect(
      searchDirectoryEntries({
        root,
        query: "hidden",
        pathFormat: "relative",
        includeFiles: true,
        includeDirectories: true,
        traversableHiddenDirectoryNames: [".hidden"],
      }),
    ).resolves.toEqual([
      { path: ".hidden/needle/hidden.txt", kind: "file" },
      { path: ".hidden/needle", kind: "directory" },
    ]);
  });

  test("returns deterministic suffix matches and excludes discovery paths", async () => {
    const root = await createTempDir("paseo-directory-suggestions-suffix-b70h-");
    roots.push(root);
    await mkdir(path.join(root, "packages", "one"), { recursive: true });
    await mkdir(path.join(root, "packages", "two"), { recursive: true });
    await writeFile(path.join(root, "packages", "one", "config.ts"), "one");
    await writeFile(path.join(root, "packages", "two", "config.ts"), "two");

    await expect(
      searchDirectoryEntries({
        root,
        query: "config.ts",
        pathFormat: "relative",
        matchMode: "suffix",
        includeFiles: true,
        includeDirectories: false,
        excludedDiscoveryPaths: [path.join(root, "packages", "one")],
      }),
    ).resolves.toEqual([{ path: "packages/two/config.ts", kind: "file" }]);
  });
});
