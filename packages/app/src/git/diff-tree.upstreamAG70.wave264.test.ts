import { expect, it } from "vitest";
import {
  buildDiffTree,
  collectDirPaths,
  compressSingleChildChains,
  flattenDiffTree,
  type DiffTreeRow,
} from "./diff-tree";
import type { ParsedDiffFile } from "@/git/use-diff-query";

function file(path: string, additions = 1, deletions = 0): ParsedDiffFile {
  return { path, isNew: false, isDeleted: false, additions, deletions, hunks: [] };
}

function labels(rows: DiffTreeRow[]): string[] {
  return rows.map((row) =>
    row.kind === "folder"
      ? `${"  ".repeat(row.depth)}[${row.displayName}]`
      : `${"  ".repeat(row.depth)}${row.file.path.split("/").at(-1)}`,
  );
}

it("builds an empty and root-file tree without inventing directories", () => {
  expect(buildDiffTree([])).toEqual({ kind: "dir", dirPath: "", name: "", children: [] });
  const root = buildDiffTree([file("README.md"), file("package.json")]);
  expect(
    root.children.map((child) => (child.kind === "file" ? child.name : child.dirPath)),
  ).toEqual(["README.md", "package.json"]);
});

it("compresses nested paths, preserves file indices, and collects logical folders", () => {
  const root = compressSingleChildChains(
    buildDiffTree([
      file("packages/app/src/a.ts", 3, 1),
      file("packages/server/b.ts", 5, 2),
      file("packages/app/src/z.ts", 1, 0),
    ]),
  );
  const rows = flattenDiffTree(root, new Set());

  expect(labels(rows)).toEqual([
    "[packages]",
    "  [app/src]",
    "    a.ts",
    "    z.ts",
    "  [server]",
    "    b.ts",
  ]);
  expect(collectDirPaths(root).sort()).toEqual(["packages", "packages/app/src", "packages/server"]);
  expect(
    rows.filter((row) => row.kind === "file").map((row) => [row.file.path, row.fileIndex]),
  ).toEqual([
    ["packages/app/src/a.ts", 0],
    ["packages/app/src/z.ts", 2],
    ["packages/server/b.ts", 1],
  ]);
});

it("collapses descendants while retaining aggregate stats and handles path edge cases", () => {
  const root = compressSingleChildChains(
    buildDiffTree([file("src/deep/one.ts", 4, 1), file("src/top.ts", 2, 3), file("root.ts", 1, 0)]),
  );
  expect(flattenDiffTree(root, new Set(["src"]))).toEqual([
    expect.objectContaining({ kind: "folder", dirPath: "src", additions: 6, deletions: 4 }),
    expect.objectContaining({ kind: "file", fileIndex: 2, depth: 0 }),
  ]);
  expect(collectDirPaths(root)).toEqual(["src", "src/deep"]);
});
