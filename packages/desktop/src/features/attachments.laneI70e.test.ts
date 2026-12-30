import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  copyAttachmentFileToManagedStorage,
  deleteManagedAttachmentFile,
  garbageCollectManagedAttachmentFiles,
  readManagedFileBase64,
  writeAttachmentBase64,
  writeAttachmentBytes,
} from "./attachments.js";

const originalPaseoHome = process.env.PASEO_HOME;
let testHome: string | null = null;

async function useTempPaseoHome(): Promise<string> {
  testHome = await mkdtemp(path.join(os.tmpdir(), "paseo-desktop-attachments-lane-i-"));
  process.env.PASEO_HOME = testHome;
  return testHome;
}

afterEach(async () => {
  if (originalPaseoHome === undefined) {
    delete process.env.PASEO_HOME;
  } else {
    process.env.PASEO_HOME = originalPaseoHome;
  }
  if (testHome) {
    await rm(testHome, { recursive: true, force: true });
    testHome = null;
  }
});

describe("desktop attachment storage lane I behavior", () => {
  it("round-trips base64 and byte payloads through managed storage", async () => {
    const home = await useTempPaseoHome();

    const base64 = await writeAttachmentBase64({
      attachmentId: "text_file",
      base64: Buffer.from("hello").toString("base64"),
      extension: "TXT",
    });
    const bytes = await writeAttachmentBytes({
      attachmentId: "binary_file",
      bytes: new Uint8Array([0, 1, 255]),
    });

    expect(base64).toEqual({
      path: path.join(home, "desktop-attachments", "text_file.txt"),
      byteSize: 5,
    });
    expect(bytes).toEqual({
      path: path.join(home, "desktop-attachments", "binary_file.bin"),
      byteSize: 3,
    });
    await expect(readManagedFileBase64({ path: base64.path })).resolves.toBe(
      Buffer.from("hello").toString("base64"),
    );
  });

  it("rejects traversal and malformed managed attachment inputs", async () => {
    await useTempPaseoHome();

    await expect(writeAttachmentBase64({ attachmentId: "../escape", base64: "a" })).rejects.toThrow(
      "Invalid attachment id",
    );
    await expect(
      writeAttachmentBytes({ attachmentId: "valid", bytes: [1], extension: ".bad!" }),
    ).rejects.toThrow("Invalid attachment extension");
    await expect(readManagedFileBase64({ path: "/tmp/outside.txt" })).rejects.toThrow(
      "Attachment path must stay within desktop-managed storage.",
    );
  });

  it("garbage-collects unreferenced files and deletes managed paths", async () => {
    const home = await useTempPaseoHome();
    const keep = await writeAttachmentBytes({ attachmentId: "keep", bytes: [1, 2] });
    const stale = await writeAttachmentBytes({ attachmentId: "stale", bytes: [3, 4] });
    const source = path.join(home, "source.bin");
    await writeFile(source, Buffer.from([5, 6]));
    const copied = await copyAttachmentFileToManagedStorage({
      attachmentId: "copied",
      sourcePath: source,
      extension: ".dat",
    });

    await expect(
      garbageCollectManagedAttachmentFiles({ referencedIds: ["keep", 42] }),
    ).resolves.toBe(2);
    await expect(readdir(path.dirname(keep.path))).resolves.toEqual([path.basename(keep.path)]);
    await expect(readFile(stale.path)).rejects.toThrow();
    await expect(readFile(copied.path)).rejects.toThrow();

    await expect(deleteManagedAttachmentFile({ path: keep.path })).resolves.toBe(true);
    await expect(readdir(path.dirname(keep.path))).resolves.toEqual([]);
  });
});
