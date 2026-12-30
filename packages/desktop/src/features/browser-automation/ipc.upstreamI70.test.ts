import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleBrowserAutomationCommand } from "./ipc.js";

const BROWSER_ID = "66666666-6666-4666-8666-666666666666";
const HOST_ID = 1200;

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));

const browserWebviews = vi.hoisted(() => ({
  listRegisteredPaseoBrowserIdsForWorkspace: vi.fn(),
  getPaseoBrowserWebContentsForHostWindow: vi.fn(),
  getPaseoBrowserScope: vi.fn(),
  getWorkspaceActivePaseoBrowserIdForHostWindow: vi.fn(),
}));

vi.mock("../browser-webviews/index.js", () => browserWebviews);

class LaneWebContents {
  public readonly debugger = {
    isAttached: () => false,
    attach: () => {},
    sendCommand: async () => ({ ok: true }),
  };
  private readonly destroyedListeners: Array<() => void> = [];
  public constructor(public readonly id: number) {}
  public getURL(): string {
    return "https://example.test/route";
  }
  public getTitle(): string {
    return "Routed browser";
  }
  public canGoBack(): boolean {
    return true;
  }
  public canGoForward(): boolean {
    return false;
  }
  public isLoading(): boolean {
    return false;
  }
  public isDestroyed(): boolean {
    return false;
  }
  public async executeJavaScript(): Promise<unknown> {
    return null;
  }
  public async loadURL(): Promise<void> {}
  public goBack(): void {}
  public goForward(): void {}
  public reload(): void {}
  public beginFrameSubscription(): void {}
  public endFrameSubscription(): void {}
  public invalidate(): void {}
  public getBackgroundThrottling(): boolean {
    return true;
  }
  public setBackgroundThrottling(): void {}
  public sendInputEvent(): void {}
  public async insertText(): Promise<void> {}
  public on(
    event: "console-message",
    _listener: (
      event: unknown,
      level: unknown,
      message: unknown,
      line: unknown,
      sourceId: unknown,
    ) => void,
  ): void {
    if (event !== "console-message") throw new Error(`Unexpected event: ${event}`);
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
}

const guest = new LaneWebContents(1300);
const host = { id: HOST_ID, once: (_event: "destroyed", _listener: () => void) => {} };

beforeEach(() => {
  browserWebviews.listRegisteredPaseoBrowserIdsForWorkspace.mockReset();
  browserWebviews.getPaseoBrowserWebContentsForHostWindow.mockReset();
  browserWebviews.getPaseoBrowserScope.mockReset();
  browserWebviews.getWorkspaceActivePaseoBrowserIdForHostWindow.mockReset();
  browserWebviews.listRegisteredPaseoBrowserIdsForWorkspace.mockReturnValue([BROWSER_ID]);
  browserWebviews.getPaseoBrowserWebContentsForHostWindow.mockReturnValue(guest);
  browserWebviews.getPaseoBrowserScope.mockReturnValue({
    serverId: "server-a",
    workspaceId: "workspace-a",
  });
  browserWebviews.getWorkspaceActivePaseoBrowserIdForHostWindow.mockReturnValue(BROWSER_ID);
});

describe("browser automation IPC upstream behavior", () => {
  it("rejects an invalid execution context before parsing the automation request", async () => {
    const response = await handleBrowserAutomationCommand({
      event: { sender: host },
      rawRequest: {
        type: "browser.automation.execute.request",
        requestId: "invalid-context",
        workspaceId: "workspace-a",
        command: { command: "list_tabs", args: {} },
      },
      rawContext: { serverId: "", uploadRoot: null },
    });

    expect(response).toEqual({
      requestId: "invalid-context",
      ok: false,
      error: {
        code: "browser_unsupported",
        message: "Invalid automation execution context.",
        retryable: false,
      },
    });
    expect(browserWebviews.listRegisteredPaseoBrowserIdsForWorkspace).not.toHaveBeenCalled();
  });

  it("routes list_tabs by server and workspace and returns the active guest", async () => {
    const response = await handleBrowserAutomationCommand({
      event: { sender: host },
      rawRequest: {
        type: "browser.automation.execute.request",
        requestId: "route-list",
        workspaceId: "workspace-a",
        command: { command: "list_tabs", args: {} },
      },
      rawContext: { serverId: "server-a", uploadRoot: null },
    });

    expect(response).toEqual({
      requestId: "route-list",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserId: BROWSER_ID,
            workspaceId: "workspace-a",
            url: "https://example.test/route",
            title: "Routed browser",
            isActive: true,
            isLoading: false,
            canGoBack: true,
            canGoForward: false,
          },
        ],
      },
    });
    expect(browserWebviews.listRegisteredPaseoBrowserIdsForWorkspace).toHaveBeenCalledWith({
      serverId: "server-a",
      workspaceId: "workspace-a",
    });
  });

  it("recovers from a wrong workspace by denying it, then serving the correct scope", async () => {
    browserWebviews.listRegisteredPaseoBrowserIdsForWorkspace.mockImplementation((scope) =>
      scope.workspaceId === "workspace-a" ? [BROWSER_ID] : [],
    );

    const wrong = await handleBrowserAutomationCommand({
      event: { sender: host },
      rawRequest: {
        type: "browser.automation.execute.request",
        requestId: "wrong-workspace",
        workspaceId: "workspace-b",
        command: { command: "list_tabs", args: {} },
      },
      rawContext: { serverId: "server-a", uploadRoot: null },
    });
    const right = await handleBrowserAutomationCommand({
      event: { sender: host },
      rawRequest: {
        type: "browser.automation.execute.request",
        requestId: "right-workspace",
        workspaceId: "workspace-a",
        command: { command: "list_tabs", args: {} },
      },
      rawContext: { serverId: "server-a", uploadRoot: null },
    });

    expect(wrong).toEqual({
      requestId: "wrong-workspace",
      ok: true,
      result: { command: "list_tabs", tabs: [] },
    });
    expect(right).toEqual({
      requestId: "right-workspace",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserId: BROWSER_ID,
            workspaceId: "workspace-a",
            url: "https://example.test/route",
            title: "Routed browser",
            isActive: true,
            isLoading: false,
            canGoBack: true,
            canGoForward: false,
          },
        ],
      },
    });
  });
});
