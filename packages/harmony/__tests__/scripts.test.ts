import { spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import fs from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { sharedPreviewSource } from "../scripts/harmony-project.mjs";
import { afterEach, describe, expect, it } from "vitest";

interface ScriptResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const HARMONY_DIR = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

// Exercise the same ArkTS used by DevEco, with Node's real filesystem behind the native API.
function loadArkModule(source: string, imports: Record<string, unknown> = {}) {
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return runInNewContext(`${code}\nexports`, { exports: {}, require: (id: string) => imports[id] });
}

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

  it("uses the desktop trust anchor by default, keeps private pairings and remembers offline mode", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-harmony-preview-"));
    toolHomes.push(dir);
    const desktop = JSON.parse(
      await readFile(path.join(HARMONY_DIR, "../desktop/src/features/dev-assets.json"), "utf8"),
    );
    const shared = loadArkModule(await sharedPreviewSource());
    const source = await readFile(path.join(HARMONY_DIR, "dev/ets/web/dev-pairing.ets"), "utf8");
    const preview = loadArkModule(source, {
      "./shared-preview": shared,
      "@ohos.file.fs": {
        default: {
          accessSync: fs.existsSync,
          readTextSync: (file: string) => fs.readFileSync(file, "utf8"),
          OpenMode: {
            WRITE_ONLY: fs.constants.O_WRONLY,
            CREATE: fs.constants.O_CREAT,
            TRUNC: fs.constants.O_TRUNC,
          },
          openSync: (file: string, flags: number) => ({ fd: fs.openSync(file, flags) }),
          writeSync: fs.writeSync,
          closeSync: ({ fd }: { fd: number }) => fs.closeSync(fd),
          renameSync: fs.renameSync,
          unlinkSync: fs.unlinkSync,
        },
      },
    });
    const profile = preview.loadPreviewServer(dir);
    const certificate = new X509Certificate(Buffer.from(profile.ca, "base64"));
    expect(certificate.fingerprint256.replaceAll(":", "").toLowerCase()).toBe(
      desktop.certificateSha256,
    );
    expect(profile.pin).toBe(
      createHash("sha256")
        .update(certificate.publicKey.export({ type: "spki", format: "der" }))
        .digest("base64"),
    );
    expect(preview.hotHeaders(profile)).toEqual({
      Origin: `https://${desktop.ip}:${desktop.port}`,
    });
    expect(profile).not.toHaveProperty("accessToken");

    const file = path.join(dir, "dev-pairing.json");
    const custom = {
      ...profile,
      ip: "192.0.2.4",
      port: 18444,
      kind: "qdl-harmony-dev-v1",
      accessToken: "f".repeat(64),
    };
    await writeFile(file, JSON.stringify(custom));
    expect(preview.loadPreviewServer(dir)).toEqual(custom);
    expect(preview.hotHeaders(preview.loadPreviewServer(dir))).toEqual({
      "X-Qdl-Dev": custom.accessToken,
    });
    preview.selectPreview(dir, "bundled");
    expect(preview.loadPreviewServer(dir)).toBeNull();
    expect(await readFile(file, "utf8")).not.toContain(custom.accessToken);
    preview.selectPreview(dir, "shared");
    expect(preview.loadPreviewServer(dir)).toEqual(profile);
    await writeFile(file, JSON.stringify({ ...custom, accessToken: undefined }));
    expect(() => preview.loadPreviewServer(dir)).toThrow("Invalid pairing");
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
