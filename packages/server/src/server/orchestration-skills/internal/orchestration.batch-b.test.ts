import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  getSkillsStatus,
  installSkills,
  uninstallSkills,
  updateSkills,
  type SkillSelection,
  type SkillTargets,
} from "./operations.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

async function createTargets(): Promise<SkillTargets> {
  const root = await createTempDir("paseo-orchestration-skills-batch-b-", { cleanup: "manual" });
  roots.push(root);
  const targets = {
    sourceDir: path.join(root, "bundle"),
    installDirs: [path.join(root, "agents"), path.join(root, "claude")],
    codexDir: path.join(root, "codex"),
  } satisfies SkillTargets;
  await mkdir(path.join(targets.sourceDir, "alpha"), { recursive: true });
  await mkdir(path.join(targets.sourceDir, "beta"), { recursive: true });
  await writeFile(path.join(targets.sourceDir, "alpha", "SKILL.md"), "alpha-v1");
  await writeFile(path.join(targets.sourceDir, "beta", "SKILL.md"), "beta-v1");
  return targets;
}

describe("orchestration skill convergence", () => {
  test("installs selected skills into every target and reports convergence", async () => {
    const targets = await createTargets();
    const selection: SkillSelection = { mode: "custom", skills: ["alpha"] };

    await expect(getSkillsStatus(targets, selection)).resolves.toEqual({
      state: "not-installed",
      ops: [{ kind: "add", name: "alpha" }],
      available: ["alpha", "beta"],
      installed: [],
    });
    await installSkills(targets, selection);
    await expect(getSkillsStatus(targets, selection)).resolves.toMatchObject({
      state: "up-to-date",
      ops: [],
      installed: ["alpha"],
    });
    await expect(
      readFile(path.join(targets.installDirs[0]!, "alpha", "SKILL.md"), "utf8"),
    ).resolves.toBe("alpha-v1");
    await expect(
      readFile(path.join(targets.installDirs[1]!, "alpha", "SKILL.md"), "utf8"),
    ).resolves.toBe("alpha-v1");
  });

  test("repairs managed drift without deleting an unrelated file", async () => {
    const targets = await createTargets();
    const selection: SkillSelection = { mode: "all" };
    await installSkills(targets, selection);
    await writeFile(path.join(targets.installDirs[0]!, "alpha", "SKILL.md"), "edited-by-user");
    await writeFile(path.join(targets.installDirs[0]!, "alpha", "keep.txt"), "user-file");

    await expect(getSkillsStatus(targets, selection)).resolves.toMatchObject({
      state: "drift",
      ops: [{ kind: "update", name: "alpha" }],
    });
    await updateSkills(targets, selection);
    await expect(
      readFile(path.join(targets.installDirs[0]!, "alpha", "SKILL.md"), "utf8"),
    ).resolves.toBe("alpha-v1");
    await expect(
      readFile(path.join(targets.installDirs[0]!, "alpha", "keep.txt"), "utf8"),
    ).resolves.toBe("user-file");
  });

  test("uninstall removes managed skill directories and leaves unrelated files alone", async () => {
    const targets = await createTargets();
    await installSkills(targets, { mode: "all" });
    await mkdir(path.join(targets.installDirs[0]!, "unrelated"), { recursive: true });
    await writeFile(path.join(targets.installDirs[0]!, "unrelated", "keep.txt"), "keep");

    await uninstallSkills(targets, { mode: "all" });
    await expect(getSkillsStatus(targets, { mode: "all" })).resolves.toMatchObject({
      state: "not-installed",
      ops: [
        { kind: "add", name: "alpha" },
        { kind: "add", name: "beta" },
      ],
      installed: [],
    });
    await expect(
      readFile(path.join(targets.installDirs[0]!, "unrelated", "keep.txt"), "utf8"),
    ).resolves.toBe("keep");
  });
});
