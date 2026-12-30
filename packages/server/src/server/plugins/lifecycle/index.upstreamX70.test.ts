import { afterEach, describe, expect, test } from "vitest";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PluginHookHandlers } from "./index.js";

const paseo = createPaseoApi(
  new DaemonClient({ url: "ws://127.0.0.1:1/ws", clientId: "upstream-lifecycle-x70" }),
);

const pending = new Set<PluginHookHandlers>();
afterEach(() => {
  for (const hooks of pending) hooks.close();
  pending.clear();
});

function markAborted(resolve: () => void, state: { value: boolean }): () => void {
  return () => {
    state.value = true;
    resolve();
  };
}

function rejectCancelled(reject: (error: Error) => void): () => void {
  return () => reject(new Error("cancelled"));
}

function createHandlers(): PluginHookHandlers {
  const hooks = new PluginHookHandlers(() => undefined);
  pending.add(hooks);
  return hooks;
}

describe("upstream plugin lifecycle coordination", () => {
  test("unregisters one listener without removing a newer listener for the same hook", async () => {
    const hooks = createHandlers();
    const removeOld = hooks.addHook("workspace.create.before", async ({ request }) => ({
      ...request,
      title: "old",
    }));
    const removeNew = hooks.addHook("workspace.create.before", async ({ request }) => ({
      ...request,
      title: "new",
    }));

    removeOld();
    removeOld();
    await expect(
      hooks.invoke(
        "create",
        "workspace.create.before",
        { source: { kind: "directory", path: "/project" } },
        paseo,
      ),
    ).resolves.toEqual({ source: { kind: "directory", path: "/project" }, title: "new" });

    removeNew();
    expect(hooks.catalog()).toEqual([]);
  });

  test("aborts sibling archive checks on failure and recovers for the next invocation", async () => {
    const hooks = createHandlers();
    const siblingAborted = { value: false };
    hooks.addHook("workspace.archive.before", async (_input, context) => {
      await new Promise<void>((resolve) => {
        context.signal.addEventListener("abort", markAborted(resolve, siblingAborted), {
          once: true,
        });
      });
    });
    hooks.addHook("workspace.archive.before", async () => {
      throw new Error("preview failed");
    });

    await expect(
      hooks.invoke("archive-1", "workspace.archive.before", { workspace: { id: "wks" } }, paseo),
    ).rejects.toThrow("preview failed");
    expect(siblingAborted.value).toBe(true);

    const recovered = createHandlers();
    recovered.addHook("workspace.archive.before", async () => ({ warnings: [] }));
    await expect(
      recovered.invoke(
        "archive-2",
        "workspace.archive.before",
        { workspace: { id: "wks" } },
        paseo,
      ),
    ).resolves.toEqual({ warnings: [] });
  });

  test("cancels an active before hook and does not leave a stale active invocation", async () => {
    const hooks = createHandlers();
    let started = false;
    hooks.addHook("workspace.create.before", async (_input, context) => {
      started = true;
      await new Promise<void>((_resolve, reject) => {
        context.signal.addEventListener("abort", rejectCancelled(reject), { once: true });
      });
      return undefined;
    });

    const invocation = hooks.invoke(
      "operation-1",
      "workspace.create.before",
      { source: { kind: "directory", path: "/project" } },
      paseo,
    );
    await Promise.resolve();
    expect(started).toBe(true);
    hooks.cancel("operation-1");
    await expect(invocation).rejects.toThrow("cancelled");

    const noStaleInvocation = createHandlers();
    noStaleInvocation.addHook("workspace.create.before", async ({ request }) => request);
    await expect(
      noStaleInvocation.invoke(
        "operation-1",
        "workspace.create.before",
        { source: { kind: "directory", path: "/project" } },
        paseo,
      ),
    ).resolves.toEqual({ source: { kind: "directory", path: "/project" } });
  });
});
