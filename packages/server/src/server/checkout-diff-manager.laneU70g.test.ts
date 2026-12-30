import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import { CheckoutDiffManager, type CheckoutDiffSnapshotPayload } from "./checkout-diff-manager.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { createFileObserver } from "./file-observer/index.js";
import { createTempDir, removeTempDir } from "../test-utils/temp-dir.js";

async function createManager(root: string) {
  const observer = createFileObserver();
  const manager = new CheckoutDiffManager({
    logger: pino({ level: "silent" }),
    paseoHome: root,
    workspaceRuntimeStore: createWorkspaceRuntimeStore(),
    workspaceGitService: {
      async requestWorkingTreeWatch(cwd, onChange) {
        const subscription = await observer.subscribe(cwd, () => onChange(), {
          ignore: [join(cwd, ".git")],
        });
        return { repoRoot: cwd, unsubscribe: () => subscription.unsubscribe() };
      },
    },
  });
  return { manager, observer };
}

async function initRepo(root: string): Promise<void> {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  await writeFile(join(root, "README"), "base\n");
  git("add", ".");
  git("-c", "commit.gpgsign=false", "commit", "-m", "base");
}

test("normalizes compare targets and reports real diff errors", async () => {
  const root = await createTempDir("paseo-checkout-diff-independent-");
  const { manager, observer } = await createManager(root);
  try {
    await initRepo(root);
    await writeFile(join(root, "changed.ts"), "const value = 1;\n");
    const result = await manager.read({
      cwd: root,
      compare: { mode: "uncommitted", ignoreWhitespace: false },
    });
    expect(result.cwd).toBe(root);
    expect(result.files.map((file) => file.path)).toEqual(["changed.ts"]);
    expect(result.error).toBeNull();

    await expect(
      manager.read({ cwd: root, compare: { mode: "base", baseRef: "missing-ref" } }),
    ).resolves.toMatchObject({
      cwd: root,
      files: [],
      error: { code: "UNKNOWN", message: expect.stringContaining("missing-ref") },
    });
  } finally {
    await manager.dispose();
    await observer.close();
    await removeTempDir(root);
  }
});

test("shares one target, aborts one opening subscriber, and releases after the final unsubscribe", async () => {
  const root = await createTempDir("paseo-checkout-diff-sharing-");
  const { manager, observer } = await createManager(root);
  try {
    await initRepo(root);
    const abort = new AbortController();
    const firstUpdates: CheckoutDiffSnapshotPayload[] = [];
    const secondUpdates: CheckoutDiffSnapshotPayload[] = [];
    const first = manager.subscribe(
      { cwd: root, compare: { mode: "uncommitted" }, signal: abort.signal },
      (snapshot) => firstUpdates.push(snapshot),
    );
    const second = manager.subscribe({ cwd: root, compare: { mode: "uncommitted" } }, (snapshot) =>
      secondUpdates.push(snapshot),
    );
    const [firstSubscription, secondSubscription] = await Promise.all([first, second]);
    abort.abort();
    await firstSubscription.unsubscribe();
    expect(manager.getMetrics().checkoutDiffSubscriptionCount).toBe(1);
    await secondSubscription.unsubscribe();
    expect(manager.getMetrics().checkoutDiffTargetCount).toBe(0);
    expect(firstUpdates).toEqual([]);
    expect(secondUpdates).toEqual([]);
  } finally {
    await manager.dispose();
    await observer.close();
    await removeTempDir(root);
  }
});

test("deduplicates refresh notifications and dispose releases active subscriptions", async () => {
  const root = await createTempDir("paseo-checkout-diff-refresh-");
  const { manager, observer } = await createManager(root);
  try {
    await initRepo(root);
    const listener = vi.fn();
    const subscription = await manager.subscribe(
      { cwd: root, compare: { mode: "uncommitted" } },
      listener,
    );
    await writeFile(join(root, "new.ts"), "new\n");
    const hasNewFile = () =>
      listener.mock.calls
        .flat()
        .some((snapshot: CheckoutDiffSnapshotPayload) =>
          snapshot.files.some((file) => file.path === "new.ts"),
        );
    await expect.poll(hasNewFile, { timeout: 5000 }).toBe(true);
    const countAfterChange = listener.mock.calls.length;
    await manager.dispose();
    expect(listener.mock.calls.length).toBe(countAfterChange);
    await subscription.unsubscribe();
    expect(manager.getMetrics().checkoutDiffTargetCount).toBe(0);
  } finally {
    await observer.close();
    await removeTempDir(root);
  }
});
