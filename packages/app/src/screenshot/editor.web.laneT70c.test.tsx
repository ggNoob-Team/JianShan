/** @vitest-environment jsdom */
import React from "react";
import { createRoot } from "react-dom/client";
import { act, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { manipulate, persistAttachmentFromBlob, translate } = vi.hoisted(() => ({
  manipulate: vi.fn(),
  persistAttachmentFromBlob: vi.fn(),
  translate: (key: string) => key,
}));

vi.mock("expo-image-manipulator", () => ({
  ImageManipulator: { manipulate },
  SaveFormat: { PNG: "png" },
}));
vi.mock("@/attachments/service", () => ({ persistAttachmentFromBlob }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: translate }),
}));

import { ScreenshotEditor } from "./editor.web";

class FixtureImage extends EventTarget {
  naturalWidth = 400;
  naturalHeight = 200;
  private currentSrc = "";

  get src(): string {
    return this.currentSrc;
  }

  set src(value: string) {
    this.currentSrc = value;
    queueMicrotask(() => this.dispatchEvent(new Event("load")));
  }
}

function required<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Expected fixture element ${selector}`);
  return element;
}

function renderEditor() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onCancel = vi.fn();
  const onComplete = vi.fn().mockResolvedValue(undefined);
  act(() => {
    root.render(
      <ScreenshotEditor sourceUri="blob:initial" onCancel={onCancel} onComplete={onComplete} />,
    );
  });
  return { container, root, onCancel, onComplete };
}

async function settleImageLoad() {
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  manipulate.mockReset();
  persistAttachmentFromBlob.mockReset();
});

describe("web screenshot editor lane T behavior", () => {
  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 432 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 430 });
    vi.stubGlobal("Image", FixtureImage);
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: () => null,
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "getBoundingClientRect", {
      configurable: true,
      value() {
        return { left: 0, top: 0, width: this.width || 400, height: this.height || 200 };
      },
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "setPointerCapture", {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "toBlob", {
      configurable: true,
      value(callback: BlobCallback) {
        callback(new Blob(["png-bytes"], { type: "image/png" }));
      },
    });
  });

  it("loads the image, draws text through the DOM editor, and supports undo", async () => {
    const { container, root } = renderEditor();
    await settleImageLoad();
    const canvas = container.querySelector<HTMLCanvasElement>('[data-testid="screenshot-canvas"]');
    if (!canvas) throw new Error("Expected screenshot canvas");
    expect(container.querySelector('[data-testid="screenshot-editor"]')).not.toBeNull();

    fireEvent.click(required(container, '[data-testid="screenshot-tool-text"]'));
    fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 40, clientY: 30 });
    const input = container.querySelector<HTMLInputElement>(
      '[data-testid="screenshot-text-input"]',
    );
    if (!input) throw new Error("Expected text editor input");
    fireEvent.change(input, { target: { value: "Release marker" } });
    fireEvent.click(required(container, '[data-testid="screenshot-text-add"]'));
    expect(
      container.querySelector('[data-testid="screenshot-tool-undo"]')?.hasAttribute("disabled"),
    ).toBe(false);

    fireEvent.click(required(container, '[data-testid="screenshot-tool-undo"]'));
    expect(
      container.querySelector('[data-testid="screenshot-tool-undo"]')?.hasAttribute("disabled"),
    ).toBe(true);
    act(() => root.unmount());
  });

  it("applies a crop and releases the manipulator resources", async () => {
    const rendered = {
      uri: "blob:cropped",
      saveAsync: vi.fn().mockResolvedValue({ uri: "blob:cropped" }),
      release: vi.fn(),
    };
    const manipulator = {
      crop: vi.fn(),
      renderAsync: vi.fn().mockResolvedValue(rendered),
      release: vi.fn(),
    };
    manipulate.mockReturnValue(manipulator);
    const { container, root } = renderEditor();
    await settleImageLoad();

    fireEvent.click(required(container, '[data-testid="screenshot-tool-crop"]'));
    expect(container.querySelector('[data-testid="screenshot-editor-apply-crop"]')).not.toBeNull();
    fireEvent.click(required(container, '[data-testid="screenshot-editor-apply-crop"]'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(manipulate).toHaveBeenCalledWith("blob:initial");
    expect(manipulator.crop).toHaveBeenCalledWith({
      originX: 16,
      originY: 16,
      width: 368,
      height: 168,
    });
    expect(rendered.saveAsync).toHaveBeenCalledWith({ format: "png" });
    expect(rendered.release).toHaveBeenCalledOnce();
    expect(manipulator.release).toHaveBeenCalledOnce();
    expect(container.querySelector('[data-testid="screenshot-editor-apply-crop"]')).toBeNull();
    act(() => root.unmount());
  });

  it("keeps the crop editor actionable after a manipulator failure", async () => {
    const manipulator = {
      crop: vi.fn(),
      renderAsync: vi.fn().mockRejectedValue(new Error("decoder failed")),
      release: vi.fn(),
    };
    manipulate.mockReturnValue(manipulator);
    const { container, root } = renderEditor();
    await settleImageLoad();
    fireEvent.click(required(container, '[data-testid="screenshot-tool-crop"]'));
    fireEvent.click(required(container, '[data-testid="screenshot-editor-apply-crop"]'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("screenshot.errors.crop");
    expect(container.querySelector('[data-testid="screenshot-editor-apply-crop"]')).not.toBeNull();
    expect(manipulator.release).toHaveBeenCalledOnce();
    act(() => root.unmount());
  });

  it("reports a saved attachment and surfaces save failures", async () => {
    persistAttachmentFromBlob.mockResolvedValue({
      id: "att_editor",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "att_editor",
      createdAt: 1766880000000,
    });
    const success = renderEditor();
    await settleImageLoad();
    fireEvent.click(required(success.container, '[data-testid="screenshot-editor-send"]'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(persistAttachmentFromBlob).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: "image/png", blob: expect.any(Blob) }),
    );
    expect(success.onComplete).toHaveBeenCalledWith(expect.objectContaining({ id: "att_editor" }));
    act(() => success.root.unmount());

    persistAttachmentFromBlob.mockRejectedValue(new Error("storage full"));
    const failed = renderEditor();
    await settleImageLoad();
    fireEvent.click(required(failed.container, '[data-testid="screenshot-editor-send"]'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(failed.container.textContent).toContain("screenshot.errors.save");
    expect(failed.onComplete).not.toHaveBeenCalled();
    act(() => failed.root.unmount());
  });
});
