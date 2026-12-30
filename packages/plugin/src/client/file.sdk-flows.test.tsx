// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  PluginFileConflictError,
  PluginFileDeletedError,
  type PluginFile,
  useFileBytes,
  useFileText,
  useFileUrl,
} from "./file.js";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

interface FakeFile extends PluginFile {
  emit(event: { type: "changed" } | { type: "deleted" }): void;
  listenerCount(): number;
}

function createFile(
  readText: () => Promise<string>,
  readBytes: () => Promise<Uint8Array> = async () => new Uint8Array([1, 2]),
  url: () => Promise<string> = async () => "blob:file",
): FakeFile {
  const listeners = new Set<(event: { type: "changed" } | { type: "deleted" }) => void>();
  return {
    path: "/repo/file.txt",
    name: "file.txt",
    extension: "txt",
    size: 2,
    modifiedAt: "2026-12-28T00:00:00.000Z",
    mimeType: "text/plain",
    readText,
    readBytes,
    url,
    writeText: async () => undefined,
    writeBytes: async () => undefined,
    watch(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(event) {
      for (const listener of listeners) listener(event);
    },
    listenerCount: () => listeners.size,
  };
}

function Probe({ file, mode }: { file: PluginFile; mode: "text" | "bytes" | "url" }): ReactNode {
  const text = useFileText(file);
  const bytes = useFileBytes(file);
  const url = useFileUrl(file);
  if (mode === "text") {
    return <output data-testid="state">{text.status === "ready" ? text.text : text.status}</output>;
  }
  if (mode === "bytes") {
    return (
      <output data-testid="state">
        {bytes.status === "ready" ? Array.from(bytes.bytes).join(",") : bytes.status}
      </output>
    );
  }
  return <output data-testid="state">{url.status === "ready" ? url.url : url.status}</output>;
}

const roots = new Map<HTMLDivElement, Root>();

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
});

function container(): HTMLDivElement {
  const element = document.createElement("div");
  document.body.append(element);
  return element;
}

async function render(element: ReactNode, target: HTMLDivElement): Promise<void> {
  let root = roots.get(target);
  if (!root) {
    root = createRoot(target);
    roots.set(target, root);
  }
  await act(async () => {
    root.render(element);
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(async () => {
  await act(async () => {
    for (const root of roots.values()) root.unmount();
    roots.clear();
  });
  document.body.replaceChildren();
});

describe("plugin file SDK read flows", () => {
  it("keeps the last ready text while a changed-file reread is pending", async () => {
    let read: () => Promise<string> = async () => "before";
    const changedRead: { resolve?: (value: string) => void } = {};
    const file = createFile(() => read());
    const target = container();

    await render(<Probe file={file} mode="text" />, target);
    expect(target.textContent).toBe("before");

    read = () =>
      new Promise<string>((resolve) => {
        changedRead.resolve = resolve;
      });
    await act(async () => {
      file.emit({ type: "changed" });
      await Promise.resolve();
    });
    expect(target.textContent).toBe("before");

    const finishChangedRead = changedRead.resolve;
    if (!finishChangedRead) throw new Error("Expected the changed read to be pending");
    await act(async () => {
      finishChangedRead("after");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(target.textContent).toBe("after");
  });

  it("turns deletion notifications into a typed error and unsubscribes on unmount", async () => {
    const file = createFile(async () => "content");
    const target = container();
    await render(<Probe file={file} mode="text" />, target);
    expect(target.textContent).toBe("content");
    expect(file.listenerCount()).toBe(3);

    await act(async () => {
      file.emit({ type: "deleted" });
      await Promise.resolve();
    });
    expect(target.textContent).toBe("error");
    expect(file.listenerCount()).toBe(3);

    await act(async () => {
      for (const root of roots.values()) root.unmount();
      roots.clear();
    });
    expect(file.listenerCount()).toBe(0);
  });

  it("ignores a stale read after the panel switches to another file", async () => {
    const oldRead: { resolve?: (value: string) => void } = {};
    const oldFile = createFile(
      () =>
        new Promise<string>((resolve) => {
          oldRead.resolve = resolve;
        }),
    );
    const newFile = createFile(async () => "new file");
    const target = container();

    await render(<Probe file={oldFile} mode="text" />, target);
    await render(<Probe file={newFile} mode="text" />, target);
    expect(target.textContent).toBe("new file");

    const finishOldRead = oldRead.resolve;
    if (!finishOldRead) throw new Error("Expected the old read to be pending");
    await act(async () => {
      finishOldRead("old file");
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(target.textContent).toBe("new file");
    expect(oldFile.listenerCount()).toBe(0);
    expect(newFile.listenerCount()).toBe(3);
  });

  it("exposes bytes and URLs through their own observable ready states", async () => {
    const file = createFile(
      async () => "text",
      async () => new Uint8Array([4, 5, 6]),
      async () => "blob://current",
    );
    const bytesTarget = container();
    const urlTarget = container();

    await render(<Probe file={file} mode="bytes" />, bytesTarget);
    expect(bytesTarget.textContent).toBe("4,5,6");
    await render(<Probe file={file} mode="url" />, urlTarget);
    expect(urlTarget.textContent).toBe("blob://current");
  });

  it("normalizes non-Error read failures into ordinary Error instances", async () => {
    const file = createFile(() => Promise.reject("disk unavailable"));
    const target = container();
    function ErrorProbe(): ReactNode {
      const state = useFileText(file);
      return <output>{state.status === "error" ? state.error.message : state.status}</output>;
    }

    await render(<ErrorProbe />, target);
    expect(target.textContent).toBe("disk unavailable");
  });

  it("exports distinct typed deletion and conflict errors", () => {
    const deleted = new PluginFileDeletedError();
    const conflict = new PluginFileConflictError();
    expect(deleted.name).toBe("PluginFileDeletedError");
    expect(deleted.message).toBe("The file was deleted.");
    expect(conflict.name).toBe("PluginFileConflictError");
    expect(conflict.message).toBe("The file changed on disk.");
  });
});
