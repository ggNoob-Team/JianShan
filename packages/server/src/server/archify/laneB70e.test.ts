import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { buildArchifyGenerationPrompt } from "./prompt.js";
import { scanArchifyEvidence } from "./evidence.js";
import {
  deleteArchifyArtifact,
  listArchifyArtifacts,
  openArchifyWorkspace,
  readArchifyArtifact,
  resolveArchifyArtifactDirectory,
  resolveArchifyWorkspaceDirectory,
} from "./service.js";

const roots: string[] = [];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function createWorkspace(): Promise<string> {
  const root = await createTempDir("paseo-archify-lane-b70e-", { cleanup: "manual" });
  roots.push(root);
  await mkdir(path.join(root, "packages", "core", "src"), { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "fixture-root", workspaces: ["packages/*"] }),
  );
  await writeFile(
    path.join(root, "packages", "core", "package.json"),
    JSON.stringify({
      name: "@fixture/core",
      scripts: { build: "tsc" },
      dependencies: { zod: "1" },
    }),
  );
  await writeFile(
    path.join(root, "packages", "core", "src", "index.ts"),
    "export function answer(): number { return 42; }\n",
  );
  await writeFile(path.join(root, "packages", "app.ts"), "import { answer } from './core';\n");
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.name", "Archify Lane B70e"]);
  git(root, ["config", "user.email", "archify-lane-b70e@example.invalid"]);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-m", "fixture"]);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

describe("Archify evidence and artifact lane B70e", () => {
  test("scans a local workspace, persists evidence, and reuses the unchanged revision", async () => {
    const cwd = await createWorkspace();
    const paseoHome = await createTempDir("paseo-archify-evidence-home-b70e-", {
      cleanup: "manual",
    });
    roots.push(paseoHome);

    const first = await scanArchifyEvidence({
      paseoHome,
      workspaceId: "workspace-lane",
      cwd,
    });
    const second = await scanArchifyEvidence({
      paseoHome,
      workspaceId: "workspace-lane",
      cwd,
    });

    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(first.workspaceId).toBe("workspace-lane");
    expect(first.digest).toContain("@fixture/core");
    expect(first.anchors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "module", label: "@fixture/core" }),
        expect.objectContaining({ kind: "entry" }),
      ]),
    );
    expect(second.digest).toBe(first.digest);
    expect(second.revision).toBe(first.revision);

    const evidencePath = path.join(
      resolveArchifyWorkspaceDirectory(paseoHome, "workspace-lane"),
      "evidence.json",
    );
    const persisted = z
      .object({
        version: z.literal(1),
        workspaceId: z.string(),
        digestBytes: z.number().int().positive(),
      })
      .parse(JSON.parse(await readFile(evidencePath, "utf8")));
    expect(persisted).toEqual(
      expect.objectContaining({ version: 1, workspaceId: "workspace-lane" }),
    );
    expect(persisted.digestBytes).toBeGreaterThan(0);
  });

  test("keeps artifact metadata, spec, and HTML aligned through open/list/read/delete", async () => {
    const home = await createTempDir("paseo-archify-artifacts-b70e-", { cleanup: "manual" });
    roots.push(home);
    const workspaceId = "workspace-artifacts";
    const artifactId = "architecture-lane";
    const firstOpen = await openArchifyWorkspace({ paseoHome: home, workspaceId });
    expect(firstOpen).toEqual({ artifacts: [], autoGenerate: true });

    const artifactDirectory = resolveArchifyArtifactDirectory({
      paseoHome: home,
      workspaceId,
      artifactId,
    });
    await mkdir(artifactDirectory, { recursive: true });
    await writeFile(
      path.join(artifactDirectory, "metadata.json"),
      JSON.stringify({
        version: 1,
        id: artifactId,
        type: "architecture",
        title: "Offline architecture",
        createdAt: "2026-12-28T00:00:00.000Z",
        updatedAt: "2026-12-28T00:01:00.000Z",
        specBytes: 17,
        artifactBytes: 31,
        specSha256: "spec-hash",
        artifactSha256: "artifact-hash",
        generatorAgentId: null,
        request: "offline fixture",
        scope: "workspace",
      }),
    );
    await writeFile(
      path.join(artifactDirectory, "spec.json"),
      JSON.stringify({ schema_version: 1 }),
    );
    await writeFile(path.join(artifactDirectory, "artifact.html"), "<!doctype html><html></html>");

    await expect(listArchifyArtifacts({ paseoHome: home, workspaceId })).resolves.toEqual([
      {
        id: artifactId,
        type: "architecture",
        title: "Offline architecture",
        createdAt: "2026-12-28T00:00:00.000Z",
        updatedAt: "2026-12-28T00:01:00.000Z",
        specBytes: 17,
        artifactBytes: 31,
        generatorAgentId: null,
        request: "offline fixture",
        scope: "workspace",
      },
    ]);
    await expect(
      readArchifyArtifact({ paseoHome: home, workspaceId, artifactId }),
    ).resolves.toEqual(
      expect.objectContaining({
        id: artifactId,
        spec: { schema_version: 1 },
        html: "<!doctype html><html></html>",
      }),
    );
    await expect(deleteArchifyArtifact({ paseoHome: home, workspaceId, artifactId })).resolves.toBe(
      true,
    );
    await expect(deleteArchifyArtifact({ paseoHome: home, workspaceId, artifactId })).resolves.toBe(
      false,
    );
    await expect(openArchifyWorkspace({ paseoHome: home, workspaceId })).resolves.toMatchObject({
      artifacts: [],
      autoGenerate: false,
    });
    expect(
      await readFile(
        path.join(resolveArchifyWorkspaceDirectory(home, workspaceId), ".initialized"),
        "utf8",
      ),
    ).toContain("initializedAt");
  });

  test("renders a deterministic generation prompt with model-independent anchors and scope", () => {
    const prompt = buildArchifyGenerationPrompt({
      artifactPrefix: "lane-b70e",
      types: ["architecture", "sequence", "lifecycle"],
      request: "Explain the offline request path",
      scope: "packages/server/src/server/archify",
      anchors: [{ kind: "module", label: "scanArchifyEvidence", detail: "evidence.ts" }],
      evidenceDigest: "# Fixture evidence\n- @fixture/core\n- scanArchifyEvidence",
    });

    expect(prompt).toContain('artifactId="lane-b70e-architecture"');
    expect(prompt).toContain('artifactId="lane-b70e-sequence"');
    expect(prompt).toContain('artifactId="lane-b70e-lifecycle"');
    expect(prompt).toContain("scanArchifyEvidence — evidence.ts");
    expect(prompt).toContain("packages/server/src/server/archify");
    expect(prompt).toContain("Explain the offline request path");
    expect(prompt).toContain("Do not walk or search the repository to rediscover its structure");
  });
});
