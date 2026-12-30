import { describe, expect, it, vi } from "vitest";
import { PaseoBrowserWebviewRegistry } from "../browser-webviews/registry.js";
import { BrowserKeyboard } from "./index.js";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() } }));

interface SentMessage {
  channel: string;
  payload: unknown;
}

class LaneKeyboardContents {
  public readonly mainFrame = {
    framesInSubtree: [
      {
        detached: false,
        send: (channel: string, payload: unknown) => {
          this.sent.push({ channel, payload });
        },
      },
      {
        detached: true,
        send: (channel: string, payload: unknown) => {
          this.detachedFrameMessages.push({ channel, payload });
        },
      },
    ],
  };
  public readonly sent: SentMessage[] = [];
  public readonly detachedFrameMessages: SentMessage[] = [];
  public readonly ignoredMenuShortcuts: boolean[] = [];
  private destroyed = false;
  private readonly destroyedListeners: Array<() => void> = [];
  private readonly domReadyListeners: Array<() => void> = [];
  private readonly inputListeners: Array<
    (event: { preventDefault(): void }, input: Electron.Input) => void
  > = [];

  public constructor(public readonly id: number) {}

  public isDestroyed(): boolean {
    return this.destroyed;
  }

  public isLoadingMainFrame(): boolean {
    return false;
  }

  public once(event: "destroyed", listener: () => void): void {
    expect(event).toBe("destroyed");
    this.destroyedListeners.push(listener);
  }

  public on(event: "dom-ready", listener: () => void): void;
  public on(
    event: "before-input-event",
    listener: (event: { preventDefault(): void }, input: Electron.Input) => void,
  ): void;
  public on(event: "dom-ready" | "before-input-event", listener: (...args: never[]) => void): void {
    if (event === "dom-ready") {
      this.domReadyListeners.push(() => listener());
    } else {
      this.inputListeners.push((inputEvent, keyboardInput) => {
        Reflect.apply(listener, undefined, [inputEvent, keyboardInput]);
      });
    }
  }

  public setIgnoreMenuShortcuts(ignore: boolean): void {
    this.ignoredMenuShortcuts.push(ignore);
  }

  public send(_channel: string, _payload: unknown): void {}

  public stop(): void {}
  public reload(): void {}
  public reloadIgnoringCache(): void {}

  public destroy(): void {
    this.destroyed = true;
    for (const listener of this.destroyedListeners) {
      listener();
    }
  }

  public domReady(): void {
    for (const listener of this.domReadyListeners) {
      listener();
    }
  }
}

describe("browser keyboard lane I behavior", () => {
  it("publishes policy only to live frames and stops after host detachment", () => {
    const registry = new PaseoBrowserWebviewRegistry();
    const keyboard = new BrowserKeyboard(registry);
    const host = new LaneKeyboardContents(700);
    const guest = new LaneKeyboardContents(701);
    registry.registerWebContents({
      browserId: "browser-lane-i",
      hostWebContentsId: host.id,
      webContentsId: guest.id,
    });

    const policy = { menuPrefixes: [], prefixes: [] };
    keyboard.publish(host.id, policy);
    keyboard.attach({ contents: guest, hostContents: host });
    keyboard.detachHost(host.id);
    guest.domReady();

    expect(guest.sent).toEqual([
      {
        channel: "paseo:browser-keyboard-policy",
        payload: { browserId: "browser-lane-i", ...policy },
      },
    ]);
    expect(guest.detachedFrameMessages).toEqual([]);
  });

  it("does not attach a guest whose registration belongs to another host", () => {
    const registry = new PaseoBrowserWebviewRegistry();
    const keyboard = new BrowserKeyboard(registry);
    const registeredHost = new LaneKeyboardContents(710);
    const wrongHost = new LaneKeyboardContents(711);
    const guest = new LaneKeyboardContents(712);
    registry.registerWebContents({
      browserId: "browser-lane-i",
      hostWebContentsId: registeredHost.id,
      webContentsId: guest.id,
    });

    keyboard.publish(wrongHost.id, { menuPrefixes: [], prefixes: [] });
    keyboard.attach({ contents: guest, hostContents: wrongHost });
    guest.domReady();

    expect(guest.sent).toEqual([]);
    expect(guest.detachedFrameMessages).toEqual([]);
  });
});
