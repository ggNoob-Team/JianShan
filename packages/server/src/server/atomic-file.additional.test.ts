import { readFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir } from "../test-utils/temp-dir.js";
import { describe, expect, it } from "vitest";
import { writeFileAtomic, writeJsonFileAtomic } from "./atomic-file.js";

describe("atomic file helpers", () => {
  it("creates parent directories and replaces a file atomically", async () => {
    const root = await createTempDir("paseo-atomic-");
    const file = path.join(root, "nested", "value.txt");
    await writeFileAtomic(file, "first");
    await writeFileAtomic(file, "second");
    expect(await readFile(file, "utf8")).toBe("second");
  });

  it("writes readable indented JSON", async () => {
    const root = await createTempDir("paseo-json-");
    const file = path.join(root, "value.json");
    await writeJsonFileAtomic(file, { answer: 42, nested: { ok: true } });
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ answer: 42, nested: { ok: true } });
    expect(await readFile(file, "utf8")).toContain("\n  ");
  });
});
