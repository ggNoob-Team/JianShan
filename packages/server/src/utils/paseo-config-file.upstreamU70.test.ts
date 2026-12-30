import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import type { FileVersion } from "@getpaseo/protocol/messages";
import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";
import { ProjectConfigStore, type ProjectConfigFileObserver } from "./paseo-config-file.js";

class OfflineConfigObserver implements ProjectConfigFileObserver {
  readonly subscriptions: Array<{ cwd: string; listener: (version: FileVersion) => void }> = [];

  async subscribe(
    input: { cwd: string; path: string },
    listener: (version: FileVersion) => void,
  ): Promise<{ initial: FileVersion; unsubscribe: () => void }> {
    this.subscriptions.push({ cwd: input.cwd, listener });
    return {
      initial: { status: "missing", cwd: input.cwd, path: input.path },
      unsubscribe: () => undefined,
    };
  }
}

async function withStore<T>(
  run: (root: string, store: ProjectConfigStore) => Promise<T>,
): Promise<T> {
  const root = await createTempDir("paseo-config-upstream-u70-");
  const observer = new OfflineConfigObserver();
  const store = new ProjectConfigStore({ fileObserver: observer });
  try {
    return await run(root, store);
  } finally {
    store.dispose();
    await removeTempDir(root);
  }
}

test("reads invalid config errors, then recovers through a valid optimistic write", async () => {
  await withStore(async (root, store) => {
    const invalid = await store.read(root);
    if (!invalid.ok) throw new Error(`Unexpected config read failure: ${String(invalid.error)}`);
    expect(invalid.config).toBeNull();

    const first = await store.write({
      repoRoot: root,
      config: { worktree: { setup: "npm ci" } },
      expectedRevision: null,
    });
    expect(first).toMatchObject({ ok: true, config: { worktree: { setup: "npm ci" } } });
    if (!first.ok) return;

    expect(JSON.parse(await readFile(`${root}/paseo.json`, "utf8"))).toEqual({
      worktree: { setup: "npm ci" },
    });
    expect(await store.read(root)).toEqual({
      ok: true,
      config: { worktree: { setup: ["npm ci"], teardown: [] } },
    });

    const stale = await store.write({
      repoRoot: root,
      config: { worktree: { setup: "stale" } },
      expectedRevision: null,
    });
    expect(stale).toMatchObject({ ok: false, error: { code: "stale_project_config" } });
  });
});

test("serializes concurrent config edits so one revision wins and the winner remains readable", async () => {
  await withStore(async (root, store) => {
    const first = await store.write({
      repoRoot: root,
      config: { scripts: { dev: { command: "npm run dev" } } },
      expectedRevision: null,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const results = await Promise.all([
      store.write({
        repoRoot: root,
        config: { worktree: { setup: "first" } },
        expectedRevision: first.revision,
      }),
      store.write({
        repoRoot: root,
        config: { worktree: { setup: "second" } },
        expectedRevision: first.revision,
      }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toHaveLength(1);
    expect((await store.read(root)).ok).toBe(true);
  });
});
