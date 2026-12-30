/** @vitest-environment jsdom */

import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { SharedValue } from "react-native-reanimated";
import { createElement, useCallback } from "react";
import {
  serializeWorkspaceFileDragPayload,
  WORKSPACE_FILE_DRAG_MIME,
} from "@/attachments/workspace-file-drag";
import { createWorkspaceFileAttachment } from "@/attachments/workspace-file";
import type { FileDropSink } from "./types";

const mocks = vi.hoisted(() => ({
  persistAttachmentFromBlob: vi.fn(),
  getDesktopHost: vi.fn(() => null),
}));

vi.mock("@/desktop/host", () => ({ getDesktopHost: mocks.getDesktopHost }));
vi.mock("@/attachments/service", () => ({
  persistAttachmentFromBlob: mocks.persistAttachmentFromBlob,
  persistAttachmentFromFileUri: vi.fn(),
}));

import { useDropListeners } from "./use-drop-listeners";

function createSharedBoolean(initial: boolean): SharedValue<boolean> {
  let current = initial;
  return {
    get value() {
      return current;
    },
    set value(next: boolean) {
      current = next;
    },
    get() {
      return current;
    },
    set(next) {
      current = typeof next === "function" ? next(current) : next;
    },
    addListener() {},
    removeListener() {},
    modify(modifier) {
      if (modifier) current = modifier(current);
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 4; index += 1) {
    await Promise.resolve();
  }
}

function dropEvent(input: { files?: File[]; types?: string[]; workspacePayload?: string }): Event {
  const event = new Event("drop", { bubbles: true, cancelable: true });
  const files = input.files ?? [];
  const dataTransfer = {
    files,
    types: input.types ?? (files.length > 0 ? ["Files"] : []),
    dropEffect: "none",
    getData: (type: string) =>
      type === WORKSPACE_FILE_DRAG_MIME ? (input.workspacePayload ?? "") : "",
  };
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  return event;
}

function dragEvent(type: "dragenter" | "dragover" | "dragleave", dataTransfer: unknown): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  return event;
}

function DropHarness(input: {
  sink: FileDropSink | null;
  isDragging: SharedValue<boolean>;
  suppressed: SharedValue<boolean>;
  hasSink: SharedValue<boolean>;
}) {
  const ref = useDropListeners({
    isDragging: input.isDragging,
    suppressed: input.suppressed,
    hasSink: input.hasSink,
    getSink: () => (input.hasSink.value ? input.sink : null),
    disabled: false,
  });
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      ref.current = node;
    },
    [ref],
  );
  return <div ref={attach} data-testid="drop-target" />;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("useDropListeners web behavior", () => {
  test("tracks accepted drags and routes generic plus persisted image files", async () => {
    const imageAttachment = { id: "image-1", kind: "image", mimeType: "image/png" };
    mocks.persistAttachmentFromBlob.mockResolvedValue(imageAttachment);
    const isDragging = createSharedBoolean(false);
    const suppressed = createSharedBoolean(false);
    const hasSink = createSharedBoolean(true);
    const onFiles = vi.fn();
    const onGenericFiles = vi.fn();
    const sink: FileDropSink = { onFiles, onGenericFiles };
    const view = render(createElement(DropHarness, { sink, isDragging, suppressed, hasSink }));
    await act(flushMicrotasks);
    const target = view.getByTestId("drop-target");
    const image = new File(["png"], "photo.png", { type: "image/png" });
    const text = new File(["text"], "notes.txt", { type: "text/plain" });
    const dataTransfer = {
      files: [image, text],
      types: ["Files"],
      dropEffect: "none",
      getData: () => "",
    };

    act(() => {
      target.dispatchEvent(dragEvent("dragenter", dataTransfer));
    });
    expect(isDragging.value).toBe(true);

    target.dispatchEvent(dragEvent("dragover", dataTransfer));
    expect(dataTransfer.dropEffect).toBe("copy");

    await act(async () => {
      target.dispatchEvent(dropEvent({ files: [image, text] }));
      await flushMicrotasks();
    });

    expect(isDragging.value).toBe(false);
    expect(onGenericFiles).toHaveBeenCalledWith([
      { kind: "web-file", file: image },
      { kind: "web-file", file: text },
    ]);
    expect(mocks.persistAttachmentFromBlob).toHaveBeenCalledWith({
      blob: image,
      mimeType: "image/png",
      fileName: "photo.png",
    });
    expect(onFiles).toHaveBeenCalledWith([imageAttachment]);

    act(() => {
      target.dispatchEvent(dragEvent("dragleave", dataTransfer));
    });
    expect(isDragging.value).toBe(false);
    view.unmount();
  });

  test("routes a valid workspace payload but rejects suppressed, no-sink, and malformed drops", async () => {
    const isDragging = createSharedBoolean(false);
    const suppressed = createSharedBoolean(false);
    const hasSink = createSharedBoolean(true);
    const onFiles = vi.fn();
    const onWorkspaceFile = vi.fn();
    const sink: FileDropSink = { onFiles, onWorkspaceFile };
    const view = render(createElement(DropHarness, { sink, isDragging, suppressed, hasSink }));
    await act(flushMicrotasks);
    const target = view.getByTestId("drop-target");
    const payload = serializeWorkspaceFileDragPayload({
      version: 1,
      serverId: "server-1",
      workspaceId: "workspace-1",
      attachment: createWorkspaceFileAttachment({ path: "src/index.ts" }),
    });

    await act(async () => {
      target.dispatchEvent(
        dropEvent({ types: [WORKSPACE_FILE_DRAG_MIME], workspacePayload: payload }),
      );
      await flushMicrotasks();
    });
    expect(onWorkspaceFile).toHaveBeenCalledWith({
      version: 1,
      serverId: "server-1",
      workspaceId: "workspace-1",
      attachment: {
        kind: "workspace_file",
        path: "src/index.ts",
        selection: { kind: "whole_file" },
      },
    });

    suppressed.value = true;
    target.dispatchEvent(
      dropEvent({ types: [WORKSPACE_FILE_DRAG_MIME], workspacePayload: payload }),
    );
    expect(onWorkspaceFile).toHaveBeenCalledTimes(1);

    suppressed.value = false;
    hasSink.value = false;
    target.dispatchEvent(
      dropEvent({ types: [WORKSPACE_FILE_DRAG_MIME], workspacePayload: payload }),
    );
    expect(onWorkspaceFile).toHaveBeenCalledTimes(1);

    hasSink.value = true;
    target.dispatchEvent(
      dropEvent({ types: [WORKSPACE_FILE_DRAG_MIME], workspacePayload: "not-json" }),
    );
    expect(onWorkspaceFile).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});
