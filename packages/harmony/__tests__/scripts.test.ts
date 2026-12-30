import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

interface ScriptResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const HARMONY_DIR = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

async function runHarmonyScript(
  scriptName: string,
  args: string[],
  toolHome: string,
): Promise<ScriptResult> {
  const child = spawn(process.execPath, [path.join(HARMONY_DIR, "scripts", scriptName), ...args], {
    cwd: path.resolve(HARMONY_DIR, "../.."),
    env: {
      ...process.env,
      PASEO_HARMONY_HOME: toolHome,
      PASEO_HARMONY_CLT: path.join(toolHome, "command-line-tools"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });

  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  return { code, stdout, stderr };
}

describe("Harmony packaging script boundaries", () => {
  const toolHomes: string[] = [];

  afterEach(async () => {
    await Promise.all(
      toolHomes.splice(0).map((toolHome) => rm(toolHome, { recursive: true, force: true })),
    );
  });

  it("rejects an unknown build option before touching the tool home", async () => {
    const toolHome = await mkdtemp(path.join(os.tmpdir(), "paseo-harmony-build-test-"));
    toolHomes.push(toolHome);

    const result = await runHarmonyScript("build-harmony.mjs", ["--not-a-build-option"], toolHome);

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("[harmony] unknown argument: --not-a-build-option");
    expect(await readdir(toolHome)).toEqual([]);
  });

  it("rejects an incomplete export option before creating an export directory", async () => {
    const toolHome = await mkdtemp(path.join(os.tmpdir(), "paseo-harmony-export-test-"));
    toolHomes.push(toolHome);

    const result = await runHarmonyScript("export-harmony-project.mjs", ["--api"], toolHome);

    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("[harmony:export] --api needs a value");
    expect(await readdir(toolHome)).toEqual([]);
  });
});
