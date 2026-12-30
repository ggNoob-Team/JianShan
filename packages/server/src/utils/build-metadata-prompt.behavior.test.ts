import { createTestProjectConfigStore } from "../test-utils/project-config-store.js";
import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { buildMetadataPrompt } from "./build-metadata-prompt.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

describe("buildMetadataPrompt", () => {
  test("replaces each style block with the project override and preserves the contract", async () => {
    const root = await createTempDir("paseo-metadata-prompt-");
    roots.push(root);
    const projectConfigStore = createTestProjectConfigStore();
    await import("node:fs/promises").then(({ writeFile }) =>
      writeFile(
        join(root, "paseo.json"),
        JSON.stringify({
          metadataGeneration: {
            title: { instructions: "Use a concise imperative title." },
          },
        }),
      ),
    );

    const prompt = await buildMetadataPrompt({
      cwd: "/workspace/project",
      contract: "Return JSON only.",
      styles: [
        { configKey: "title", label: "Title style", default: "Use sentence case." },
        { configKey: "branchName", label: "Branch style", default: "Use kebab case." },
      ],
      after: "Do not include markdown fences.",
      trailing: "The output is consumed by automation.",
      workspaceGitService: { resolveRepoRoot: async () => root },
      projectConfigStore,
    });

    expect(prompt).toBe(
      [
        "Return JSON only.",
        "Title style:\nUse a concise imperative title.",
        "Branch style:\nUse kebab case.",
        "Do not include markdown fences.",
        "The output is consumed by automation.",
      ].join("\n\n"),
    );
  });

  test("falls back to defaults when the repository config is absent or invalid", async () => {
    const root = await createTempDir("paseo-metadata-prompt-invalid-");
    roots.push(root);
    const projectConfigStore = createTestProjectConfigStore();

    const prompt = await buildMetadataPrompt({
      cwd: "/workspace/project",
      contract: "Return JSON only.",
      styles: [{ configKey: "commitMessage", default: "Use a short command." }],
      after: "Keep it actionable.",
      workspaceGitService: { resolveRepoRoot: async () => root },
      projectConfigStore,
    });

    expect(prompt).toBe("Return JSON only.\n\nUse a short command.\n\nKeep it actionable.");
  });
});
