import { describe, expect, it, vi } from "vitest";
import type { TabImage } from "./service.js";
import { adaptWebContents, handleBrowserAutomationCommand } from "./ipc.js";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock("../browser-webviews/index.js", () => ({
  listRegisteredPaseoBrowserIds: () => [],
  listRegisteredPaseoBrowserIdsForWorkspace: () => [],
  getPaseoBrowserWebContentsForHostWindow: () => null,
  getWorkspaceActivePaseoBrowserIdForHostWindow: () => null,
  getPaseoBrowserWorkspaceId: () => null,
}));

class LaneDebugger {
  public attached = false;
  public readonly commands: Array<{ command: string; params: Record<string, unknown> }> = [];
  public isAttached(): boolean {
    return this.attached;
  }
  public attach(): void {
    this.attached = true;
  }
  public async sendCommand(command: string, params: Record<string, unknown>): Promise<unknown> {
    this.commands.push({ command, params });
    return { ok: true };
  }
}

class LaneWebContents {
  public readonly debugger = new LaneDebugger();
  public backgroundThrottling = true;
  public destroyed = false;
  public frameCallback: ((image: TabImage) => void) | null = null;
  public frameSubscriptionsEnded = 0;
  private consoleListener:
    | ((event: unknown, level: unknown, message: unknown, line: unknown, sourceId: unknown) => void)
    | null = null;
  private readonly destroyedListeners: Array<() => void> = [];

  public constructor(public readonly id: number) {}
  public getURL(): string {
    return "https://example.test";
  }
  public getTitle(): string {
    return "IPC fixture";
  }
  public canGoBack(): boolean {
    return false;
  }
  public canGoForward(): boolean {
    return false;
  }
  public isLoading(): boolean {
    return false;
  }
  public isDestroyed(): boolean {
    return this.destroyed;
  }
  public async executeJavaScript(): Promise<unknown> {
    return null;
  }
  public async loadURL(): Promise<void> {}
  public goBack(): void {}
  public goForward(): void {}
  public reload(): void {}
  public beginFrameSubscription(_onlyDirty: boolean, callback: (image: TabImage) => void): void {
    this.frameCallback = callback;
  }
  public endFrameSubscription(): void {
    this.frameSubscriptionsEnded += 1;
  }
  public invalidate(): void {}
  public getBackgroundThrottling(): boolean {
    return this.backgroundThrottling;
  }
  public setBackgroundThrottling(allowed: boolean): void {
    this.backgroundThrottling = allowed;
  }
  public sendInputEvent(): void {}
  public async insertText(): Promise<void> {}
  public on(
    event: "console-message",
    listener: (
      event: unknown,
      level: unknown,
      message: unknown,
      line: unknown,
      sourceId: unknown,
    ) => void,
  ): void {
    if (event === "console-message") this.consoleListener = listener;
  }
  public once(event: "destroyed", listener: () => void): void {
    if (event === "destroyed") this.destroyedListeners.push(listener);
  }
  public removeListener(event: "destroyed", listener: () => void): void {
    if (event === "destroyed") {
      const index = this.destroyedListeners.indexOf(listener);
      if (index >= 0) this.destroyedListeners.splice(index, 1);
    }
  }
  public emitConsole(level: unknown, message: unknown, line: unknown, sourceId: unknown): void {
    this.consoleListener?.({}, level, message, line, sourceId);
  }
  public destroy(): void {
    this.destroyed = true;
    for (const listener of this.destroyedListeners.slice()) listener();
  }
}

describe("browser automation IPC lane I-g behavior", () => {
  it("rejects calls without a host window through the command boundary", async () => {
    const response = await handleBrowserAutomationCommand({
      event: { sender: {} },
      rawRequest: { requestId: "bad-request" },
      rawContext: { serverId: "server-a", uploadRoot: null },
    });

    expect(response).toEqual({
      requestId: "bad-request",
      ok: false,
      error: {
        code: "browser_unsupported",
        message: "Browser automation requires a host window.",
      },
    });
  });

  it("cleans frame capture listeners and restores throttling after lifecycle failures", async () => {
    const contents = new LaneWebContents(902);
    const tab = adaptWebContents(contents);
    const signal = new AbortController();
    const frame = tab.captureFrame(signal.signal);
    const reason = new Error("capture cancelled");
    signal.abort(reason);

    await expect(frame).rejects.toBe(reason);
    expect(contents.frameSubscriptionsEnded).toBe(1);

    contents.backgroundThrottling = true;
    await expect(
      tab.withFrameProduction(async () => {
        expect(contents.backgroundThrottling).toBe(false);
        throw new Error("capture failed");
      }),
    ).rejects.toThrow("capture failed");
    expect(contents.backgroundThrottling).toBe(true);
  });

  it("normalizes console messages and removes per-tab state on destruction", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(123);
    try {
      const contents = new LaneWebContents(903);
      const tab = adaptWebContents(contents);
      contents.emitConsole(2, 42, 8, "fixture.ts");

      expect(tab.getConsoleMessages?.()).toEqual([
        { level: "2", message: "42", source: "fixture.ts", line: 8, timestamp: 123 },
      ]);

      contents.destroy();
      expect(tab.getConsoleMessages?.()).toEqual([]);
    } finally {
      now.mockRestore();
    }
  });
});
