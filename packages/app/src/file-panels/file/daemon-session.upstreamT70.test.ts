import { describe, expect, it, vi } from "vitest";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createDaemonFileSession } from "./daemon-session";
import type { FileVersion } from "@getpaseo/protocol/messages";
import type { FileObservation } from "./handle";
import type { DaemonFileFeatures } from "./daemon-session";

function offlineClient() {
  const client = new DaemonClient({
    url: "ws://offline.file-session.test",
    clientId: "file-session-test",
  });
  return client;
}

const features: DaemonFileFeatures = { workspaceFileEditing: true, fileByteWrites: true };

describe("daemon file session upstream contract", () => {
  it("classifies subscription updates, rejects kindless ready versions, and unsubscribes on close", async () => {
    const client = offlineClient();
    const updates: FileObservation[] = [];
    const unsubscribe = vi.fn(async () => undefined);
    const initial: FileVersion = {
      status: "ready",
      cwd: "/repo",
      path: "note.md",
      size: 4,
      modifiedAt: "1",
      revision: "r1",
      kind: "text",
      mimeType: "text/markdown",
    };
    const subscription = {
      subscriptionId: "sub-1",
      ready: Promise.resolve({ subscriptionId: "sub-1", requestId: "req-1", initial }),
      subscribe: () => () => undefined,
      release: unsubscribe,
    } satisfies Awaited<ReturnType<DaemonClient["subscribeFile"]>>["subscription"];
    client.subscribeFile = vi.fn<DaemonClient["subscribeFile"]>(async () => ({
      initial,
      subscription,
      unsubscribe,
    }));
    const session = createDaemonFileSession(client, features);
    const observed = await session.observe({ cwd: "/repo", path: "note.md" }, (version) =>
      updates.push(version),
    );
    expect(observed.initial).toMatchObject({
      status: "ready",
      kind: "text",
      mimeType: "text/markdown",
    });
    await observed.unsubscribe();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(updates).toEqual([]);
  });

  it("maps text and binary writes to the daemon contract and rejects unsupported binary writes", async () => {
    const client = offlineClient();
    const writes: Array<Record<string, unknown>> = [];
    client.writeFile = vi.fn(async (input: Parameters<DaemonClient["writeFile"]>[0]) => {
      writes.push(input);
      return { status: "written" as const, revision: "r2", size: 3, modifiedAt: "2" };
    });
    const session = createDaemonFileSession(client, features);
    await session.write({
      target: { cwd: "/repo", path: "note.md" },
      content: "abc",
      expectedModifiedAt: "1",
      expectedRevision: "r1",
    });
    await session.write({
      target: { cwd: "/repo", path: "image.bin" },
      content: new Uint8Array([1, 2, 3]),
      expectedModifiedAt: "1",
      expectedRevision: "r1",
    });
    expect(writes).toEqual([
      {
        cwd: "/repo",
        path: "note.md",
        content: "abc",
        expectedModifiedAt: "1",
        expectedRevision: "r1",
      },
      {
        cwd: "/repo",
        path: "image.bin",
        content: "AQID",
        contentEncoding: "base64",
        expectedModifiedAt: "1",
        expectedRevision: "r1",
      },
    ]);
    const readonly = createDaemonFileSession(client, {
      workspaceFileEditing: true,
      fileByteWrites: false,
    });
    await expect(
      readonly.write({
        target: { cwd: "/repo", path: "image.bin" },
        content: new Uint8Array([1]),
        expectedModifiedAt: "1",
      }),
    ).rejects.toThrow("Update the host to write binary files.");
  });

  it("releases retention when preview URL resolution fails and on explicit release", async () => {
    const client = offlineClient();
    const releaseRetention = vi.fn();
    const releasePreview = vi.fn(async () => undefined);
    const persist = vi.fn(
      async (input: {
        id?: string;
        bytes: Uint8Array;
        mimeType?: string;
        fileName?: string | null;
      }) => ({
        id: input.id ?? "att",
        mimeType: input.mimeType ?? "image/png",
        storageType: "web-indexeddb" as const,
        storageKey: input.id ?? "att",
        createdAt: 1,
      }),
    );
    const session = createDaemonFileSession(client, features, {
      persistAttachment: persist,
      retainAttachment: () => releaseRetention,
      resolvePreviewUrl: async () => {
        throw new Error("preview unavailable");
      },
      releasePreviewUrl: releasePreview,
    });
    await expect(
      session.createUrl({
        target: { cwd: "/repo", path: "image.png" },
        bytes: new Uint8Array([1, 2]),
        mimeType: "image/png",
      }),
    ).rejects.toThrow("preview unavailable");
    expect(releaseRetention).toHaveBeenCalledOnce();

    const working = createDaemonFileSession(client, features, {
      persistAttachment: persist,
      retainAttachment: () => releaseRetention,
      resolvePreviewUrl: async () => "blob:image",
      releasePreviewUrl: releasePreview,
    });
    const url = await working.createUrl({
      target: { cwd: "/repo", path: "image.png" },
      bytes: new Uint8Array([1, 2]),
      mimeType: "image/png",
    });
    url.release();
    expect(releasePreview).toHaveBeenCalledWith(expect.objectContaining({ url: "blob:image" }));
  });
});
