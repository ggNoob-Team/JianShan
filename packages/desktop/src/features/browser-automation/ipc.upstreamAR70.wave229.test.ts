import { describe, expect, it, vi } from "vitest";
import { HostSnapshotEngineRegistry, handleBrowserAutomationCommand } from "./ipc.js";

const mocks = vi.hoisted(() => ({
  listRegisteredBrowserIdsForWorkspace: vi.fn(() => [] as string[]),
  getPaseoBrowserWebContentsForHostWindow: vi.fn<
    (browserId: string, hostId: number) => MemoryWebContents | null
  >(() => null),
  getWorkspaceActivePaseoBrowserIdForHostWindow: vi.fn<
    (scope: { serverId: string; workspaceId: string }) => string | null
  >(() => null),
  getPaseoBrowserScope: vi.fn<
    (browserId: string) => { serverId: string; workspaceId: string } | null
  >(() => null),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  nativeImage: { createFromBuffer: vi.fn(() => ({ toPNG: () => new Uint8Array() })) },
}));

vi.mock("../browser-webviews/index.js", () => ({
  listRegisteredPaseoBrowserIdsForWorkspace: mocks.listRegisteredBrowserIdsForWorkspace,
  getPaseoBrowserWebContentsForHostWindow: mocks.getPaseoBrowserWebContentsForHostWindow,
  getWorkspaceActivePaseoBrowserIdForHostWindow:
    mocks.getWorkspaceActivePaseoBrowserIdForHostWindow,
  getPaseoBrowserScope: mocks.getPaseoBrowserScope,
}));

class MemoryDebugger {
  attached = false;
  readonly commands: string[] = [];

  isAttached(): boolean {
    return this.attached;
  }

  attach(): void {
    this.attached = true;
  }

  async sendCommand(command: string): Promise<unknown> {
    this.commands.push(command);
    return { ok: true };
  }
}

class MemoryWebContents {
  readonly debugger = new MemoryDebugger();
  destroyed = false;
  private readonly destroyedListeners = new Set<() => void>();

  constructor(
    readonly id: number,
    private readonly url = "https://example.test",
    private readonly title = "Example tab",
  ) {}

  getURL(): string {
    return this.url;
  }

  getTitle(): string {
    return this.title;
  }

  canGoBack(): boolean {
    return true;
  }

  canGoForward(): boolean {
    return false;
  }

  isLoading(): boolean {
    return false;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  async executeJavaScript(): Promise<unknown> {
    return null;
  }

  async loadURL(): Promise<void> {}
  goBack(): void {}
  goForward(): void {}
  reload(): void {}
  beginFrameSubscription(): void {}
  endFrameSubscription(): void {}
  invalidate(): void {}
  getBackgroundThrottling(): boolean {
    return true;
  }
  setBackgroundThrottling(): void {}
  sendInputEvent(): void {}
  async insertText(): Promise<void> {}

  on(
    event: "console-message",
    _listener: (
      event: unknown,
      level: unknown,
      message: unknown,
      line: unknown,
      sourceId: unknown,
    ) => void,
  ): void {
    expect(event).toBe("console-message");
  }

  once(event: "destroyed", listener: () => void): void {
    expect(event).toBe("destroyed");
    this.destroyedListeners.add(listener);
  }

  removeListener(event: "destroyed", listener: () => void): void {
    expect(event).toBe("destroyed");
    this.destroyedListeners.delete(listener);
  }
}

class MemoryHostWebContents {
  private destroyedListener: (() => void) | null = null;

  constructor(readonly id: number) {}

  once(event: "destroyed", listener: () => void): void {
    expect(event).toBe("destroyed");
    this.destroyedListener = listener;
  }

  destroy(): void {
    this.destroyedListener?.();
  }
}

function validRequest(command: Record<string, unknown>) {
  return {
    type: "browser.automation.execute.request",
    requestId: "ipc-ar-1",
    workspaceId: "workspace-ar",
    command,
  };
}

describe("browser automation IPC upstream boundary", () => {
  it("returns explicit failures for invalid context and malformed requests", async () => {
    const host = new MemoryHostWebContents(1201);

    await expect(
      handleBrowserAutomationCommand({
        event: { sender: host },
        rawRequest: validRequest({ command: "list_tabs", args: {} }),
        rawContext: { serverId: "", uploadRoot: null },
      }),
    ).resolves.toEqual({
      requestId: "ipc-ar-1",
      ok: false,
      error: {
        code: "browser_unsupported",
        message: "Invalid automation execution context.",
        retryable: false,
      },
    });

    await expect(
      handleBrowserAutomationCommand({
        event: { sender: host },
        rawRequest: { requestId: "malformed", command: "not-a-command" },
        rawContext: { serverId: "server-ar", uploadRoot: null },
      }),
    ).resolves.toMatchObject({
      requestId: "malformed",
      ok: false,
      error: {
        code: "browser_unsupported",
        retryable: false,
      },
    });
  });

  it("forwards a valid list request through the host-scoped registry and filters missing tabs", async () => {
    const host = new MemoryHostWebContents(1202);
    const tab = new MemoryWebContents(2201, "https://inside.example", "Inside");
    mocks.listRegisteredBrowserIdsForWorkspace.mockReturnValueOnce(["tab-present", "tab-missing"]);
    mocks.getWorkspaceActivePaseoBrowserIdForHostWindow.mockReturnValueOnce("tab-present");
    mocks.getPaseoBrowserScope.mockImplementation((browserId: string) =>
      browserId === "tab-present" ? { serverId: "server-ar", workspaceId: "workspace-ar" } : null,
    );
    mocks.getPaseoBrowserWebContentsForHostWindow.mockImplementationOnce(() => tab);

    await expect(
      handleBrowserAutomationCommand({
        event: { sender: host },
        rawRequest: validRequest({ command: "list_tabs", args: {} }),
        rawContext: { serverId: "server-ar", uploadRoot: null },
      }),
    ).resolves.toEqual({
      requestId: "ipc-ar-1",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserId: "tab-present",
            workspaceId: "workspace-ar",
            url: "https://inside.example",
            title: "Inside",
            isActive: true,
            isLoading: false,
            canGoBack: true,
            canGoForward: false,
          },
        ],
      },
    });
    expect(mocks.listRegisteredBrowserIdsForWorkspace).toHaveBeenCalledWith({
      serverId: "server-ar",
      workspaceId: "workspace-ar",
    });
  });

  it("returns tab-not-found and leaves the memory tab untouched for a missing target", async () => {
    const host = new MemoryHostWebContents(1203);
    const tab = new MemoryWebContents(2203);
    mocks.getPaseoBrowserScope.mockImplementation((browserId: string) =>
      browserId === "present" ? { serverId: "server-ar", workspaceId: "workspace-ar" } : null,
    );
    mocks.getPaseoBrowserWebContentsForHostWindow.mockReturnValue(tab);

    await expect(
      handleBrowserAutomationCommand({
        event: { sender: host },
        rawRequest: validRequest({
          command: "navigate",
          args: { browserId: "1234567890123-abcd", url: "https://replacement.example" },
        }),
        rawContext: { serverId: "server-ar", uploadRoot: null },
      }),
    ).resolves.toEqual({
      requestId: "ipc-ar-1",
      ok: false,
      error: {
        code: "browser_tab_not_found",
        message: "No browser tab found for ID: 1234567890123-abcd",
        retryable: false,
      },
    });
  });

  it("releases host snapshot engines after destruction and creates a fresh engine", () => {
    const registry = new HostSnapshotEngineRegistry();
    const host = new MemoryHostWebContents(1204);
    const first = registry.get(host);
    expect(registry.get(host)).toBe(first);

    host.destroy();

    const second = registry.get(host);
    expect(second).not.toBe(first);
    expect(registry.get(host)).toBe(second);
  });
});
