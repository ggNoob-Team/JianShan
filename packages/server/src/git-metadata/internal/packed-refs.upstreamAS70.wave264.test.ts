import { truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { MAX_PACKED_REFS_BYTES } from "./safe-file-read.js";
import {
  bufferHasPackedRefWithPrefix,
  readPackedRefOid,
  scanPackedRefsBufferForRef,
} from "./packed-refs.js";

const homes: string[] = [];
const MAIN_OID = "0123456789abcdef0123456789abcdef01234567";
const REPLACED_OID = "fedcba9876543210fedcba9876543210fedcba98";
const TAG_OID = "1111111111111111111111111111111111111111";

function packedRefs(): Buffer {
  return Buffer.from(
    [
      "# pack-refs with: peeled fully-peeled",
      `${MAIN_OID} refs/heads/main\r\n`,
      `${REPLACED_OID} refs/replace/abc\n`,
      `^${TAG_OID}\n`,
      `${TAG_OID} refs/tags/v1\n`,
      `${MAIN_OID} refs/heads/main\n`,
      "\u00a0\n",
    ].join(""),
    "utf8",
  );
}

async function createHome(): Promise<string> {
  const home = await createTempDir("paseo-packed-refs-upstream-as-wave264-", {
    cleanup: "manual",
  });
  homes.push(home);
  return home;
}

afterEach(async () => {
  for (const home of homes.splice(0).toReversed()) await removeTempDir(home);
});

describe("packed refs byte scanner and safe reader", () => {
  test("matches prefixes, skips comments and peeled lines, and uses the last matching ref", () => {
    const bytes = packedRefs();
    expect(bufferHasPackedRefWithPrefix(bytes, "refs/replace/")).toBe(true);
    expect(bufferHasPackedRefWithPrefix(bytes, "refs/remotes/")).toBe(false);
    expect(scanPackedRefsBufferForRef(bytes, "refs/heads/main")).toEqual({
      kind: "oid",
      oid: MAIN_OID,
    });
    expect(scanPackedRefsBufferForRef(bytes, "refs/tags/v1")).toEqual({
      kind: "oid",
      oid: TAG_OID,
    });
    expect(scanPackedRefsBufferForRef(bytes, "refs/missing")).toEqual({ kind: "missing" });
  });

  test("returns invalid_format for a matching ref with a malformed object ID", () => {
    const malformed = Buffer.from("not-an-object-id refs/heads/main\n", "utf8");
    expect(scanPackedRefsBufferForRef(malformed, "refs/heads/main")).toEqual({
      kind: "invalid_format",
    });
    expect(bufferHasPackedRefWithPrefix(Buffer.from("# only comments\n^peeled\n"), "refs/")).toBe(
      false,
    );
  });

  test("reads, reports missing files, and recovers from malformed or oversized packed refs", async () => {
    const home = await createHome();
    const packedPath = join(home, "packed-refs");
    await expect(readPackedRefOid(home, "refs/heads/main")).resolves.toEqual({ kind: "missing" });

    await writeFile(packedPath, packedRefs());
    await expect(readPackedRefOid(home, "refs/heads/main")).resolves.toEqual({
      kind: "oid",
      oid: MAIN_OID,
    });

    await writeFile(packedPath, "bad-object-id refs/heads/main\n");
    await expect(readPackedRefOid(home, "refs/heads/main")).resolves.toEqual({
      kind: "fallback",
      reason: "invalid_format",
    });

    await writeFile(packedPath, packedRefs());
    await expect(readPackedRefOid(home, "refs/tags/v1")).resolves.toEqual({
      kind: "oid",
      oid: TAG_OID,
    });

    await truncate(packedPath, MAX_PACKED_REFS_BYTES + 1);
    await expect(readPackedRefOid(home, "refs/heads/main")).resolves.toEqual({
      kind: "fallback",
      reason: "oversized_packed_refs",
    });
  });
});
