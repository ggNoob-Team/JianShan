import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = {
  ipcRenderer: {
    invoke: vi.fn(async () => undefined),
    on: vi.fn(),
    removeListener: vi.fn(),
  },
  exposeInMainWorld: vi.fn(),
  getPathForFile: vi.fn((file: File) => `path:${file.name}`),
};

vi.doMock("electron", () => ({
  contextBridge: { exposeInMainWorld: mocks.exposeInMainWorld },
  ipcRenderer: mocks.ipcRenderer,
  webUtils: { getPathForFile: mocks.getPathForFile },
}));

const { ipcRenderer, exposeInMainWorld, getPathForFile } = mocks;

interface DesktopBridge {
  platform: string;
  windowChromeMode: string;
  invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  getPendingOpenProject(): Promise<unknown>;
  agentNavigation: { ready(): Promise<unknown> };
  events: { on(event: string, handler: (payload: unknown) => void): Promise<() => void> };
  window: {
    openNew(options?: { pendingOpenProjectPath?: string | null }): Promise<unknown>;
    getCurrentWindow(): {
      minimize(): Promise<unknown>;
      close(): Promise<unknown>;
      toggleMaximize(): Promise<unknown>;
      isMaximized(): Promise<unknown>;
      setFullscreen(fullscreen: boolean): Promise<unknown>;
      isFullscreen(): Promise<unknown>;
      updateChrome(update: {
        backgroundColor?: string;
        trafficLightOffsetY?: number;
      }): Promise<unknown>;
      onResized(handler: (payload: unknown) => void): () => void;
      setBadgeCount(count?: number): Promise<unknown>;
    };
  };
  dialog: {
    ask(message: string, options?: Record<string, unknown>): Promise<unknown>;
    askWithCheckbox(message: string, options: Record<string, unknown>): Promise<unknown>;
    open(options?: Record<string, unknown>): Promise<unknown>;
  };
  notification: {
    isSupported(): Promise<unknown>;
    sendNotification(payload: Record<string, unknown>): Promise<unknown>;
  };
  opener: { openUrl(url: string): Promise<unknown> };
  editor: {
    listTargets(): Promise<unknown>;
    openTarget(input: Record<string, unknown>): Promise<unknown>;
  };
  webUtils: { getPathForFile(file: { name: string }): string };
  menu: {
    showContextMenu(input?: Record<string, unknown>): Promise<unknown>;
    setCapturingShortcut(capturing: boolean): Promise<unknown>;
  };
  browser: {
    profilePartition: string;
    setShortcutPolicy(input: { menuPrefixes: unknown[]; prefixes: unknown[] }): Promise<unknown>;
    registerAttachedBrowser(input: Record<string, unknown>): Promise<unknown>;
    unregisterWorkspaceBrowser(browserId: string): Promise<unknown>;
    setWorkspaceActiveBrowser(input: Record<string, unknown>): Promise<unknown>;
    focus(browserId: string): Promise<unknown>;
    openDevTools(browserId: string): Promise<unknown>;
    clearProfile(legacyBrowserIds: string[]): Promise<unknown>;
    executeAutomationCommand(request: Record<string, unknown>): Promise<unknown>;
    captureElement(browserId: string, rect: Record<string, number>): Promise<unknown>;
    copyElement(payload: Record<string, unknown>): Promise<unknown>;
  };
}

beforeAll(async () => {
  await import("./preload.js");
});

function bridge(): DesktopBridge {
  const call = exposeInMainWorld.mock.calls[0];
  expect(call?.[0]).toBe("paseoDesktop");
  return call?.[1] as DesktopBridge;
}

describe("desktop preload bridge", () => {
  beforeEach(() => {
    ipcRenderer.invoke.mockClear();
    ipcRenderer.on.mockClear();
    ipcRenderer.removeListener.mockClear();
    getPathForFile.mockClear();
  });

  it("exposes the expected platform and browser profile contract", () => {
    const desktop = bridge();

    expect(desktop.platform).toBe(process.platform);
    expect(desktop.windowChromeMode).toBe(
      process.platform === "linux" ? "custom-linux" : "custom-windows",
    );
    expect(desktop.browser.profilePartition).toBe("persist:paseo-browser");
  });

  it("routes desktop and window operations through their IPC channels", async () => {
    const desktop = bridge();
    const currentWindow = desktop.window.getCurrentWindow();

    await desktop.invoke("custom-command", { value: 1 });
    await desktop.getPendingOpenProject();
    await desktop.agentNavigation.ready();
    await desktop.window.openNew({ pendingOpenProjectPath: "/workspace/project" });
    await currentWindow.minimize();
    await currentWindow.close();
    await currentWindow.toggleMaximize();
    await currentWindow.isMaximized();
    await currentWindow.setFullscreen(true);
    await currentWindow.isFullscreen();
    await currentWindow.updateChrome({ backgroundColor: "#181B1A" });
    await currentWindow.setBadgeCount(4);

    expect(ipcRenderer.invoke.mock.calls).toEqual([
      ["paseo:invoke", "custom-command", { value: 1 }],
      ["paseo:get-pending-open-project"],
      ["paseo:agent-navigation:ready"],
      ["paseo:window:openNew", { pendingOpenProjectPath: "/workspace/project" }],
      ["paseo:window:minimize"],
      ["paseo:window:close"],
      ["paseo:window:toggleMaximize"],
      ["paseo:window:isMaximized"],
      ["paseo:window:setFullscreen", true],
      ["paseo:window:isFullscreen"],
      ["paseo:window:updateChrome", { backgroundColor: "#181B1A" }],
      ["paseo:window:setBadgeCount", 4],
    ]);
  });

  it("registers and removes event listeners without leaking the wrapper", async () => {
    const desktop = bridge();
    const handler = vi.fn();
    const disposer = await desktop.events.on("agent-status", handler);
    const eventListener = ipcRenderer.on.mock.calls[0]?.[1] as (
      event: unknown,
      payload: unknown,
    ) => void;

    eventListener({}, { status: "running" });
    disposer();

    expect(handler).toHaveBeenCalledWith({ status: "running" });
    expect(ipcRenderer.on).toHaveBeenCalledWith("paseo:event:agent-status", eventListener);
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
      "paseo:event:agent-status",
      eventListener,
    );
  });

  it("routes dialogs, notifications, editor, menu, and browser calls", async () => {
    const desktop = bridge();
    const file = { name: "notes.txt" };

    await desktop.dialog.ask("Continue?", { kind: "warning" });
    await desktop.dialog.askWithCheckbox("Remember?", { checkboxLabel: "Remember" });
    await desktop.dialog.open({ directory: true });
    await desktop.notification.isSupported();
    await desktop.notification.sendNotification({ title: "Build", body: "Done" });
    await desktop.opener.openUrl("https://example.com");
    await desktop.editor.listTargets();
    await desktop.editor.openTarget({ editorId: "code", workspacePath: "/workspace" });
    expect(desktop.webUtils.getPathForFile(file)).toBe("path:notes.txt");
    await desktop.menu.showContextMenu({ x: 10 });
    await desktop.menu.setCapturingShortcut(true);
    await desktop.browser.setShortcutPolicy({ menuPrefixes: [], prefixes: [] });
    await desktop.browser.registerAttachedBrowser({
      browserId: "browser-1",
      workspaceId: "workspace-1",
      webContentsId: 12,
    });
    await desktop.browser.unregisterWorkspaceBrowser("browser-1");
    await desktop.browser.setWorkspaceActiveBrowser({
      workspaceId: "workspace-1",
      browserId: null,
    });
    await desktop.browser.focus("browser-1");
    await desktop.browser.openDevTools("browser-1");
    await desktop.browser.clearProfile(["legacy-browser"]);
    await desktop.browser.executeAutomationCommand({ command: "list_tabs" });
    await desktop.browser.captureElement("browser-1", { x: 1, y: 2, width: 3, height: 4 });
    await desktop.browser.copyElement({ text: "copied" });

    expect(ipcRenderer.invoke.mock.calls).toEqual([
      ["paseo:dialog:ask", "Continue?", { kind: "warning" }],
      ["paseo:dialog:askWithCheckbox", "Remember?", { checkboxLabel: "Remember" }],
      ["paseo:dialog:open", { directory: true }],
      ["paseo:notification:isSupported"],
      ["paseo:notification:send", { title: "Build", body: "Done" }],
      ["paseo:opener:openUrl", "https://example.com"],
      ["paseo:editor:listTargets", undefined],
      ["paseo:editor:openTarget", { editorId: "code", workspacePath: "/workspace" }],
      ["paseo:menu:showContextMenu", { x: 10 }],
      ["paseo:menu:set-capturing-shortcut", true],
      ["paseo:browser:set-shortcut-policy", { menuPrefixes: [], prefixes: [] }],
      [
        "paseo:browser:register-attached",
        {
          browserId: "browser-1",
          workspaceId: "workspace-1",
          webContentsId: 12,
        },
      ],
      ["paseo:browser:unregister-workspace-browser", "browser-1"],
      [
        "paseo:browser:set-workspace-active-browser",
        { workspaceId: "workspace-1", browserId: null },
      ],
      ["paseo:browser:focus", "browser-1"],
      ["paseo:browser:open-devtools", "browser-1"],
      ["paseo:browser:clear-profile", ["legacy-browser"]],
      ["paseo:browser:execute-automation-command", { command: "list_tabs" }, undefined],
      ["paseo:browser:capture-element", "browser-1", { x: 1, y: 2, width: 3, height: 4 }],
      ["paseo:browser:copy-element", { text: "copied" }],
    ]);
  });

  it("removes a window resize listener after forwarding its payload", () => {
    const desktop = bridge();
    const handler = vi.fn();
    const dispose = desktop.window.getCurrentWindow().onResized(handler);
    const listener = ipcRenderer.on.mock.calls[0]?.[1] as (
      event: unknown,
      payload: unknown,
    ) => void;

    listener({}, { width: 1200, height: 800 });
    dispose();

    expect(handler).toHaveBeenCalledWith({ width: 1200, height: 800 });
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith("paseo:window:resized", listener);
  });
});
