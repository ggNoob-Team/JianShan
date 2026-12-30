import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { lstat, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  createExplorerEntry,
  deleteExplorerEntry,
  duplicateExplorerEntry,
  listDirectoryEntries,
  openExplorerFileReadSource,
  readExplorerFile,
  readExplorerFileBytes,
  streamExplorerFile,
  writeExplorerFile,
} from "./service.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

async function createRoot(): Promise<string> {
  const root = await createTempDir("paseo-file-explorer-lane-u70-");
  roots.push(root);
  return root;
}

describe("file explorer service behavior", () => {
  test("loads directory entries while skipping a dangling link and classifies file content", async () => {
    const root = await createRoot();
    await writeFile(path.join(root, "readme.md"), "# Paseo\n", "utf8");
    await writeFile(path.join(root, "payload.dat"), Buffer.from([0, 1, 2, 3]));
    await symlink(path.join(root, "gone.txt"), path.join(root, "dangling.txt"));

    const directory = await listDirectoryEntries({ root });

    expect(directory.path).toBe(".");
    expect(
      directory.entries
        .map(({ name, kind, path: entryPath }) => ({ name, kind, path: entryPath }))
        .sort((left, right) => left.name.localeCompare(right.name)),
    ).toEqual([
      { name: "payload.dat", kind: "file", path: "payload.dat" },
      { name: "readme.md", kind: "file", path: "readme.md" },
    ]);

    const text = await readExplorerFile({ root, relativePath: "readme.md" });
    expect(text).toMatchObject({
      path: "readme.md",
      kind: "text",
      encoding: "utf-8",
      content: "# Paseo\n",
      mimeType: "text/plain",
    });

    const binary = await readExplorerFileBytes({ root, relativePath: "payload.dat" });
    expect(binary).toMatchObject({
      path: "payload.dat",
      kind: "binary",
      encoding: "binary",
      mimeType: "application/octet-stream",
    });
    expect([...binary.bytes]).toEqual([0, 1, 2, 3]);
  });

  test("streams a real file and rejects a revision changed before the read source closes", async () => {
    const root = await createRoot();
    const filePath = path.join(root, "large.txt");
    const content = "0123456789".repeat(30_000);
    await writeFile(filePath, content, "utf8");

    let streamed = "";
    let metadata: { path: string; kind: string; encoding: string; size: number } | undefined;
    await streamExplorerFile({ root, relativePath: "large.txt" }, async (file) => {
      metadata = {
        path: file.path,
        kind: file.kind,
        encoding: file.encoding,
        size: file.size,
      };
      for await (const chunk of file.chunks) streamed += Buffer.from(chunk).toString("utf8");
    });

    expect(metadata).toEqual({
      path: "large.txt",
      kind: "text",
      encoding: "utf-8",
      size: Buffer.byteLength(content),
    });
    expect(streamed).toBe(content);

    const source = await openExplorerFileReadSource({ root, relativePath: "large.txt" });
    expect(Buffer.from(await source.readChunk(10, 5)).toString("utf8")).toBe("01234");
    await writeFile(filePath, `${content.slice(0, -1)}x`, "utf8");
    await expect(source.close()).rejects.toThrow("File changed during transfer");
  });

  test("writes base64 content, reports a missing-file conflict, and leaves no temporary entry", async () => {
    const root = await createRoot();
    const filePath = path.join(root, "payload.bin");
    await writeFile(filePath, Buffer.from([1, 2, 3]), { mode: 0o644 });

    const current = await readExplorerFileBytes({ root, relativePath: "payload.bin" });
    const result = await writeExplorerFile({
      root,
      relativePath: "payload.bin",
      content: Buffer.from([9, 8, 7]).toString("base64"),
      contentEncoding: "base64",
      expectedModifiedAt: current.modifiedAt,
      expectedRevision: current.revision,
    });

    expect(result.status).toBe("written");
    expect([...(await readFile(filePath))]).toEqual([9, 8, 7]);

    const missing = await writeExplorerFile({
      root,
      relativePath: "missing.txt",
      content: "new",
      expectedModifiedAt: current.modifiedAt,
    });
    expect(missing).toEqual({
      status: "conflict",
      version: { status: "missing", cwd: root, path: "missing.txt" },
    });
    expect(
      (await readdir(root)).some((name) => name.startsWith(".paseo-") && name.endsWith(".tmp")),
    ).toBe(false);
  });

  test("creates, duplicates, and deletes entries on the real filesystem", async () => {
    const root = await createRoot();
    const createDirectory = await createExplorerEntry({
      root,
      parentPath: ".",
      name: "notes",
      kind: "directory",
    });
    expect(createDirectory).toEqual({ status: "ok", path: "notes" });

    const createFile = await createExplorerEntry({
      root,
      parentPath: "notes",
      name: "note.txt",
      kind: "file",
    });
    expect(createFile).toEqual({ status: "ok", path: "notes/note.txt" });
    await writeFile(path.join(root, "notes", "note.txt"), "original", "utf8");

    const duplicate = await duplicateExplorerEntry({ root, relativePath: "notes/note.txt" });
    expect(duplicate).toEqual({ status: "ok", path: "notes/note copy.txt" });
    const secondDuplicate = await duplicateExplorerEntry({ root, relativePath: "notes/note.txt" });
    expect(secondDuplicate).toEqual({ status: "ok", path: "notes/note copy 2.txt" });
    expect(await readFile(path.join(root, "notes", "note copy.txt"), "utf8")).toBe("original");

    const invalid = await createExplorerEntry({
      root,
      parentPath: ".",
      name: "../escape",
      kind: "file",
    });
    expect(invalid).toEqual({ status: "error", error: "Name cannot contain path separators" });

    const deleted = await deleteExplorerEntry({ root, relativePath: "notes" });
    expect(deleted).toEqual({ status: "ok", path: "notes" });
    await expect(lstat(path.join(root, "notes"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
