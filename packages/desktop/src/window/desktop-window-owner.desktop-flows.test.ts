import { describe, expect, it } from "vitest";
import { createDesktopWindowOwner, type OwnedDesktopWindow } from "./desktop-window-owner.js";

interface AgentTarget {
  agentId: string;
}

interface CreateRecord {
  initialRoute: string | null;
  restoreWindowState: boolean;
}

interface WindowFixture extends OwnedDesktopWindow<AgentTarget> {
  destroyed: boolean;
  visible: boolean;
  minimized: boolean;
  restored: number;
  shown: number;
  focused: number;
}

function createWindowFixture(webContentsId: number): WindowFixture {
  return {
    webContentsId,
    destroyed: false,
    visible: true,
    minimized: false,
    restored: 0,
    shown: 0,
    focused: 0,
    isDestroyed() {
      return this.destroyed;
    },
    isVisible() {
      return this.visible;
    },
    isMinimized() {
      return this.minimized;
    },
    restore() {
      this.restored += 1;
      this.minimized = false;
    },
    show() {
      this.shown += 1;
      this.visible = true;
    },
    focus() {
      this.focused += 1;
    },
    sendNavigation() {},
  };
}

function createHarness() {
  const windows: WindowFixture[] = [];
  const creates: CreateRecord[] = [];
  const delivered: Array<{ webContentsId: number; target: AgentTarget }> = [];
  const sent: AgentTarget[] = [];
  let nextId = 1;
  let focused: WindowFixture | null = null;
  let onClosed: ((webContentsId: number) => void) | null = null;
  let onCreated: ((webContentsId: number) => void) | null = null;
  let deliverNavigation: (webContentsId: number, target: AgentTarget) => AgentTarget | null = (
    _webContentsId,
    target,
  ) => target;
  let createWindow:
    | ((input: {
        initialRoute: string | null;
        restoreWindowState: boolean;
        onCreated(webContentsId: number): void;
        onClosed(webContentsId: number): void;
      }) => Promise<OwnedDesktopWindow<AgentTarget>>)
    | null = null;

  const owner = createDesktopWindowOwner<AgentTarget>({
    async create(input) {
      creates.push({
        initialRoute: input.initialRoute,
        restoreWindowState: input.restoreWindowState,
      });
      onCreated = input.onCreated;
      onClosed = input.onClosed;
      if (createWindow) return createWindow(input);
      const window = createWindowFixture(nextId++);
      windows.push(window);
      input.onCreated(window.webContentsId);
      return window;
    },
    windows: () => windows,
    focusedWindow: () => focused,
    navigationRoute: (target) => `/agent/${target.agentId}`,
    deliverNavigation: (webContentsId, target) => {
      delivered.push({ webContentsId, target });
      return deliverNavigation(webContentsId, target);
    },
  });

  return {
    owner,
    windows,
    creates,
    delivered,
    sent,
    setFocused(window: WindowFixture | null) {
      focused = window;
    },
    close(webContentsId: number) {
      onClosed?.(webContentsId);
    },
    markCreated(webContentsId: number) {
      onCreated?.(webContentsId);
    },
    setDeliverAgent(callback: (webContentsId: number, target: AgentTarget) => AgentTarget | null) {
      deliverNavigation = callback;
    },
    setCreateWindow(
      callback: (input: {
        initialRoute: string | null;
        restoreWindowState: boolean;
        onCreated(webContentsId: number): void;
        onClosed(webContentsId: number): void;
      }) => Promise<OwnedDesktopWindow<AgentTarget>>,
    ) {
      createWindow = callback;
    },
  };
}

describe("desktop window owner behavioral flows", () => {
  it("opens a primary window with the agent route when no usable window exists", async () => {
    const harness = createHarness();
    await harness.owner.openOrFocusNavigation({ agentId: "agent-42" });

    expect(harness.creates).toEqual([
      { initialRoute: "/agent/agent-42", restoreWindowState: true },
    ]);
    expect(harness.windows).toHaveLength(1);
    expect(harness.delivered).toEqual([]);
  });

  it("restores, shows, focuses, and delivers to an existing minimized window", async () => {
    const harness = createHarness();
    await harness.owner.openPrimary();
    const window = harness.windows[0];
    if (!window) throw new Error("Expected a created window");
    window.minimized = true;
    window.visible = false;
    harness.setFocused(window);

    const received: AgentTarget[] = [];
    window.sendNavigation = (target) => received.push(target);
    await harness.owner.openOrFocusNavigation({ agentId: "agent-7" });

    expect(window.restored).toBe(1);
    expect(window.shown).toBe(1);
    expect(window.focused).toBe(1);
    expect(harness.delivered).toEqual([
      { webContentsId: window.webContentsId, target: { agentId: "agent-7" } },
    ]);
    expect(received).toEqual([{ agentId: "agent-7" }]);
  });

  it("shares concurrent agent-window creation and routes the second request after creation", async () => {
    const harness = createHarness();
    let resolveCreate: (window: OwnedDesktopWindow<AgentTarget>) => void = () => {
      throw new Error("The window creation promise was not initialized");
    };
    harness.setCreateWindow(
      (input) =>
        new Promise<OwnedDesktopWindow<AgentTarget>>((resolve) => {
          input.onCreated(77);
          resolveCreate = resolve;
        }),
    );

    const first = harness.owner.openOrFocusNavigation({ agentId: "agent-first" });
    const second = harness.owner.openOrFocusNavigation({ agentId: "agent-second" });
    await Promise.resolve();
    expect(harness.creates).toEqual([
      { initialRoute: "/agent/agent-first", restoreWindowState: true },
    ]);

    const created = createWindowFixture(77);
    harness.windows.push(created);
    resolveCreate(created);
    await Promise.all([first, second]);

    expect(harness.creates).toEqual([
      { initialRoute: "/agent/agent-first", restoreWindowState: true },
    ]);
    expect(harness.delivered).toEqual([{ webContentsId: 77, target: { agentId: "agent-second" } }]);
  });

  it("skips delivery when the window inbox declines the target", async () => {
    const harness = createHarness();
    await harness.owner.openPrimary();
    const window = harness.windows[0];
    if (!window) throw new Error("Expected a created window");
    harness.setFocused(window);
    window.sendNavigation = (target) => harness.sent.push(target);
    harness.setDeliverAgent(() => null);
    await harness.owner.openOrFocusNavigation({ agentId: "agent-no-inbox" });

    expect(harness.sent).toEqual([]);
    expect(harness.delivered).toEqual([
      { webContentsId: window.webContentsId, target: { agentId: "agent-no-inbox" } },
    ]);
  });

  it("clears pending project routing on close and restores a primary only when no windows remain", async () => {
    const harness = createHarness();
    await harness.owner.openAdditional({ pendingProjectPath: "/repo/project" });
    expect(harness.owner.takePendingProject(1)).toBe("/repo/project");
    await harness.owner.openAdditional({ pendingProjectPath: "/repo/second" });
    expect(harness.owner.takePendingProject(2)).toBe("/repo/second");

    harness.close(1);
    expect(harness.owner.takePendingProject(1)).toBeNull();
    await harness.owner.restoreWhenActivated();
    expect(harness.creates).toHaveLength(2);

    harness.windows.length = 0;
    await harness.owner.restoreWhenActivated();
    expect(harness.creates).toHaveLength(3);
    expect(harness.creates[2]).toEqual({ initialRoute: null, restoreWindowState: true });
  });
});
