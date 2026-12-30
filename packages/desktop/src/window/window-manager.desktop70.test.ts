import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { MenuItemConstructorOptions } from "electron";

const electron = vi.hoisted(() => ({
  app: {
    on: vi.fn(),
    removeListener: vi.fn(),
    setBadgeCount: vi.fn(),
  },
  BrowserWindow: { fromWebContents: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  clipboard: { writeText: vi.fn() },
  ipcMain: { handle: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
  shell: { openExternal: vi.fn(async () => {}) },
}));

vi.mock("electron", () => electron);

import {
  buildStandardContextMenuItems,
  setupWindowResizeEvents,
  setupWindowStatePersistence,
} from "./window-manager.js";

class FakeWebContents extends EventEmitter {
  public destroyed = false;
  public readonly sent: Array<{ channel: string; payload: unknown }> = [];
  public readonly replacedWords: string[] = [];
  public readonly copiedImages: Array<{ x: number; y: number }> = [];
  public readonly downloadedUrls: string[] = [];
  public readonly session = {
    addWordToSpellCheckerDictionary: (word: string) => this.replacedWords.push(`dict:${word}`),
  };

  public isDestroyed(): boolean {
    return this.destroyed;
  }

  public send(channel: string, payload: unknown): void {
    this.sent.push({ channel, payload });
  }

  public replaceMisspelling(word: string): void {
    this.replacedWords.push(word);
  }

  public copyImageAt(x: number, y: number): void {
    this.copiedImages.push({ x, y });
  }

  public downloadURL(url: string): void {
    this.downloadedUrls.push(url);
  }
}

class FakeWindow extends EventEmitter {
  public readonly webContents = new FakeWebContents();
  public destroyed = false;
  public minimized = false;
  public fullscreen = false;
  public maximized = false;
  public bounds = { x: 40, y: 50, width: 1000, height: 700 };

  public isDestroyed(): boolean {
    return this.destroyed;
  }
  public isMinimized(): boolean {
    return this.minimized;
  }
  public isFullScreen(): boolean {
    return this.fullscreen;
  }
  public isMaximized(): boolean {
    return this.maximized;
  }
  public getNormalBounds(): typeof this.bounds {
    return this.bounds;
  }
}

describe("desktop window manager behavioral gaps", () => {
  it("publishes resize and fullscreen events only while both window surfaces are alive", () => {
    const win = new FakeWindow();
    Reflect.apply(setupWindowResizeEvents, undefined, [win]);

    win.emit("resize");
    win.emit("enter-full-screen");
    win.emit("leave-full-screen");
    expect(win.webContents.sent).toEqual([
      { channel: "paseo:window:resized", payload: {} },
      { channel: "paseo:window:resized", payload: {} },
      { channel: "paseo:window:resized", payload: {} },
    ]);

    win.webContents.destroyed = true;
    win.emit("resize");
    win.webContents.destroyed = false;
    win.destroyed = true;
    win.emit("resize");
    expect(win.webContents.sent).toHaveLength(3);
  });

  it("forwards resize and fullscreen events while the window remains usable", () => {
    const win = new FakeWindow();
    Reflect.apply(setupWindowResizeEvents, undefined, [win]);

    win.emit("resize");
    win.emit("enter-full-screen");
    win.emit("leave-full-screen");

    expect(win.webContents.sent).toEqual([
      { channel: "paseo:window:resized", payload: {} },
      { channel: "paseo:window:resized", payload: {} },
      { channel: "paseo:window:resized", payload: {} },
    ]);
    win.webContents.destroyed = true;
    win.emit("resize");
    expect(win.webContents.sent).toHaveLength(3);
  });

  it("builds actionable spellcheck, link, image, and editable context actions", async () => {
    const contents = new FakeWebContents();
    const openLink = vi.fn();
    const items: MenuItemConstructorOptions[] = Reflect.apply(
      buildStandardContextMenuItems,
      undefined,
      [
        contents,
        {
          misspelledWord: "recieve",
          dictionarySuggestions: ["receive"],
          linkURL: "https://example.com/docs",
          hasImageContents: true,
          srcURL: "https://example.com/image.png",
          x: 12,
          y: 13,
          isEditable: true,
          editFlags: { canCut: true, canCopy: false, canPaste: true },
          selectionText: "selected",
        },
        { onOpenLink: openLink },
      ],
    );

    expect(items.map((item) => item.label ?? item.role ?? item.type)).toEqual([
      "receive",
      "separator",
      "Add to Dictionary",
      "separator",
      "Open Link in Browser",
      "Copy Link Address",
      "separator",
      "Copy Image",
      "Save Image As…",
      "separator",
      "cut",
      "copy",
      "paste",
      "separator",
      "selectAll",
    ]);

    for (const item of items) {
      if (item.click) {
        await Reflect.apply(item.click, undefined, [undefined, undefined, undefined]);
      }
    }

    expect(contents.replacedWords).toEqual(["receive", "dict:recieve"]);
    expect(electron.clipboard.writeText).toHaveBeenCalledWith("https://example.com/docs");
    expect(contents.copiedImages).toEqual([{ x: 12, y: 13 }]);
    expect(contents.downloadedUrls).toEqual(["https://example.com/image.png"]);
    expect(openLink).toHaveBeenCalledWith("https://example.com/docs");
  });

  it("captures the latest normal geometry and flushes it synchronously on close", () => {
    const win = new FakeWindow();
    const store = { save: vi.fn(async () => {}), saveSync: vi.fn() };
    Reflect.apply(setupWindowStatePersistence, undefined, [win, store]);

    win.emit("resize");
    win.bounds = { x: 60, y: 70, width: 1100, height: 750 };
    win.emit("move");
    win.emit("close");
    win.emit("close");

    expect(store.saveSync).toHaveBeenCalledOnce();
    expect(store.saveSync).toHaveBeenCalledWith({
      x: 60,
      y: 70,
      width: 1100,
      height: 750,
      isMaximized: false,
    });
    expect(electron.app.on).toHaveBeenCalledWith("before-quit", expect.any(Function));

    win.emit("closed");
    expect(electron.app.removeListener).toHaveBeenCalledWith("before-quit", expect.any(Function));
  });
});
