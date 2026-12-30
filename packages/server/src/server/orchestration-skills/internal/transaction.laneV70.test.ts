import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { syncSkills } from "./sync.js";
import { beginSkillsTransaction, recoverInterruptedSkillTransactions } from "./transaction.js";
import type { SkillSelection, SkillTargets } from "./operations.js";

const roots: string[] = [];

async function createTargets(): Promise<SkillTargets> {
  const root = await createTempDir("orchestration-transaction-lane-v70-", { cleanup: "manual" });
  roots.push(root);
  const targets = {
    sourceDir: path.join(root, "bundle"),
    installDirs: [path.join(root, "agents"), path.join(root, "claude")],
    codexDir: path.join(root, "codex"),
  } satisfies SkillTargets;
  await mkdir(path.join(targets.sourceDir, "alpha"), { recursive: true });
  await writeFile(path.join(targets.sourceDir, "alpha", "SKILL.md"), "alpha-v2");
  return targets;
}

async function transactionDirs(targets: SkillTargets): Promise<string[]> {
  return (await readdir(path.dirname(targets.installDirs[0]!))).filter((entry) =>
    entry.startsWith(".paseo-skills-transaction-"),
  );
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

describe("skills transaction lane V70", () => {
  test("rollback restores the captured update and keeps user files while commit keeps deletes removed", async () => {
    const targets = await createTargets();
    const liveSkill = path.join(targets.installDirs[0]!, "alpha");
    await mkdir(liveSkill, { recursive: true });
    await writeFile(path.join(liveSkill, "SKILL.md"), "alpha-v1");
    await writeFile(path.join(liveSkill, "user-notes.txt"), "keep me");

    const previous: SkillSelection = { mode: "all" };
    const next: SkillSelection = { mode: "custom", skills: [] };
    const updateTransaction = await beginSkillsTransaction(targets, previous, next, [
      { kind: "update", name: "alpha" },
    ]);
    await syncSkills({
      sourceDir: targets.sourceDir,
      installDirs: targets.installDirs,
      codexDir: targets.codexDir,
      skillNames: ["alpha"],
    });
    await updateTransaction.rollback();

    await expect(readFile(path.join(liveSkill, "SKILL.md"), "utf8")).resolves.toBe("alpha-v1");
    await expect(readFile(path.join(liveSkill, "user-notes.txt"), "utf8")).resolves.toBe("keep me");
    await expect(transactionDirs(targets)).resolves.toEqual([]);

    const deleteTransaction = await beginSkillsTransaction(targets, previous, next, [
      { kind: "delete", name: "alpha" },
    ]);
    await expect(readFile(path.join(liveSkill, "SKILL.md"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await deleteTransaction.commit();
    await expect(readFile(path.join(liveSkill, "SKILL.md"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(transactionDirs(targets)).resolves.toEqual([]);
  });

  test("startup recovery restores an interrupted transaction only when the committed selection is still previous", async () => {
    const targets = await createTargets();
    const liveSkill = path.join(targets.installDirs[0]!, "alpha");
    await mkdir(liveSkill, { recursive: true });
    await writeFile(path.join(liveSkill, "SKILL.md"), "alpha-v1");
    await writeFile(path.join(liveSkill, "user-notes.txt"), "preserve this");

    const previous: SkillSelection = { mode: "all" };
    const next: SkillSelection = { mode: "custom", skills: [] };
    await beginSkillsTransaction(targets, previous, next, [{ kind: "delete", name: "alpha" }]);
    await recoverInterruptedSkillTransactions(targets, previous);

    await expect(readFile(path.join(liveSkill, "SKILL.md"), "utf8")).resolves.toBe("alpha-v1");
    await expect(readFile(path.join(liveSkill, "user-notes.txt"), "utf8")).resolves.toBe(
      "preserve this",
    );
    await expect(transactionDirs(targets)).resolves.toEqual([]);

    await beginSkillsTransaction(targets, previous, next, [{ kind: "delete", name: "alpha" }]);
    await recoverInterruptedSkillTransactions(targets, next);
    await expect(readFile(path.join(liveSkill, "SKILL.md"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(transactionDirs(targets)).resolves.toEqual([]);
  });
});
