/** @vitest-environment jsdom */

import { act, cleanup, renderHook } from "@testing-library/react";
import { DaemonClient, type ConnectionState } from "@getpaseo/client/internal/daemon-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DESKTOP_IDLE_POLL_INTERVAL_MS, HEARTBEAT_INTERVAL_MS } from "./client-activity-tracker";

const appStateRuntime = vi.hoisted(() => {
  const listeners = new Set<(state: string) => void>();
  return {
    currentState: "active" as string,
    listeners,
    reset() {
      this.currentState = "active";
      this.listeners.clear();
    },
    emit(state: string) {
      this.currentState = state;
      for (const listener of this.listeners) listener(state);
    },
  };
});

const platformRuntime = vi.hoisted(() => ({ electron: false }));
const desktopIdleRuntime = vi.hoisted(() => ({ read: vi.fn() }));

vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  AppState: {
    get currentState() {
      return appStateRuntime.currentState;
    },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      appStateRuntime.listeners.add(listener);
      return { remove: () => appStateRuntime.listeners.delete(listener) };
    },
  },
}));

vi.mock("@/constants/platform", () => ({
  getIsElectron: () => platformRuntime.electron,
  isNative: false,
  isWeb: true,
}));

vi.mock("@/desktop/electron/idle", () => ({
  readDesktopSystemIdleTimeMs: desktopIdleRuntime.read,
}));

import { useClientActivity } from "./use-client-activity";

const START_MS = new Date("2026-12-28T08:00:00.000Z").getTime();

type ActivityHeartbeat = Parameters<DaemonClient["sendHeartbeat"]>[0];

type ActivityListener = (state: ConnectionState) => void;

class OfflineActivityClient extends DaemonClient {
  readonly heartbeats: ActivityHeartbeat[] = [];
  private state: ConnectionState = { status: "idle" };
  private readonly listeners = new Set<ActivityListener>();

  constructor(readonly hostId: string) {
    super({
      url: `ws://${hostId}.lane.test/ws`,
      clientId: `client-${hostId}`,
      reconnect: { enabled: false },
    });
  }

  get isConnected(): boolean {
    return this.state.status === "connected";
  }

  get lastError(): string | null {
    return this.state.status === "disconnected" ? (this.state.reason ?? null) : null;
  }

  get authFailureReason(): null {
    return null;
  }

  getConnectionState(): ConnectionState {
    return this.state;
  }

  async connect(): Promise<void> {
    this.setConnectionState({ status: "connected" });
  }

  async close(): Promise<void> {
    this.setConnectionState({ status: "disposed" });
  }

  setReconnectEnabled(_enabled: boolean): void {}

  sendHeartbeat(payload: ActivityHeartbeat): void {
    this.heartbeats.push(payload);
  }

  subscribeConnectionStatus(listener: ActivityListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  setConnectionState(state: ConnectionState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function renderActivity(
  client: DaemonClient,
  props: {
    focusedAgentId: string | null;
    focusedTerminalId: string | null;
    onAppResumed?: (awayMs: number) => void;
  },
) {
  return renderHook(
    (input: typeof props) =>
      useClientActivity({
        client,
        focusedAgentId: input.focusedAgentId,
        focusedTerminalId: input.focusedTerminalId,
        onAppResumed: input.onAppResumed,
      }),
    { initialProps: props },
  );
}

describe("useClientActivity lane AC70f", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START_MS);
    appStateRuntime.reset();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    platformRuntime.electron = false;
    desktopIdleRuntime.read.mockReset();
    desktopIdleRuntime.read.mockResolvedValue(0);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("reports connected activity with the current focus and latest user event", () => {
    const client = new OfflineActivityClient("host-a");
    client.setConnectionState({ status: "connected" });
    const hook = renderActivity(client, {
      focusedAgentId: "agent-a",
      focusedTerminalId: "terminal-a",
    });

    expect(client.heartbeats).toEqual([
      {
        deviceType: "web",
        focusedAgentId: "agent-a",
        focusedTerminalId: "terminal-a",
        lastActivityAt: new Date(START_MS).toISOString(),
        appVisible: true,
        appVisibilityChangedAt: new Date(START_MS).toISOString(),
      },
    ]);

    act(() => {
      vi.advanceTimersByTime(1_000);
      window.dispatchEvent(new Event("pointerdown"));
    });
    expect(client.heartbeats).toHaveLength(2);
    expect(client.heartbeats[1]).toMatchObject({
      focusedAgentId: "agent-a",
      focusedTerminalId: "terminal-a",
      lastActivityAt: new Date(START_MS + 1_000).toISOString(),
    });

    act(() => {
      vi.advanceTimersByTime(1_000);
      window.dispatchEvent(new Event("keydown"));
    });
    expect(client.heartbeats).toHaveLength(2);

    act(() => {
      vi.advanceTimersByTime(5_000);
      window.dispatchEvent(new Event("focus"));
    });
    expect(client.heartbeats).toHaveLength(3);
    expect(client.heartbeats[2]).toMatchObject({
      lastActivityAt: new Date(START_MS + 7_000).toISOString(),
    });

    hook.unmount();
  });

  it("preserves focus-change heartbeat order across independent hosts", () => {
    const firstHost = new OfflineActivityClient("host-a");
    const secondHost = new OfflineActivityClient("host-b");
    firstHost.setConnectionState({ status: "connected" });
    secondHost.setConnectionState({ status: "connected" });

    const firstHook = renderActivity(firstHost, {
      focusedAgentId: "agent-a",
      focusedTerminalId: null,
    });
    const secondHook = renderActivity(secondHost, {
      focusedAgentId: "agent-b",
      focusedTerminalId: "terminal-b",
    });

    act(() => {
      firstHook.rerender({ focusedAgentId: "agent-a-2", focusedTerminalId: null });
      secondHook.rerender({ focusedAgentId: "agent-b", focusedTerminalId: "terminal-b-2" });
    });

    expect(
      firstHost.heartbeats.map(({ focusedAgentId, focusedTerminalId }) => [
        focusedAgentId,
        focusedTerminalId,
      ]),
    ).toEqual([
      ["agent-a", null],
      ["agent-a-2", null],
    ]);
    expect(
      secondHost.heartbeats.map(({ focusedAgentId, focusedTerminalId }) => [
        focusedAgentId,
        focusedTerminalId,
      ]),
    ).toEqual([
      ["agent-b", "terminal-b"],
      ["agent-b", "terminal-b-2"],
    ]);

    firstHook.unmount();
    secondHook.unmount();
  });

  it("stops heartbeats while disconnected and retries immediately when the host reconnects", () => {
    const client = new OfflineActivityClient("host-retry");
    const hook = renderActivity(client, {
      focusedAgentId: "agent-retry",
      focusedTerminalId: null,
    });

    expect(client.heartbeats).toEqual([]);

    act(() => {
      window.dispatchEvent(new Event("pointerdown"));
      vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);
    });
    expect(client.heartbeats).toEqual([]);

    act(() => {
      client.setConnectionState({ status: "connected" });
    });
    expect(client.heartbeats).toHaveLength(1);

    act(() => {
      vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    });
    expect(client.heartbeats).toHaveLength(2);

    act(() => {
      client.setConnectionState({ status: "disconnected", reason: "offline" });
      vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);
    });
    expect(client.heartbeats).toHaveLength(2);

    act(() => {
      client.setConnectionState({ status: "connected" });
    });
    expect(client.heartbeats).toHaveLength(3);

    hook.unmount();
  });

  it("tracks native app-state transitions and sends the resumed heartbeat", () => {
    const onAppResumed = vi.fn<(awayMs: number) => void>();
    const client = new OfflineActivityClient("host-app-state");
    client.setConnectionState({ status: "connected" });
    const hook = renderActivity(client, {
      focusedAgentId: "agent-app-state",
      focusedTerminalId: null,
      onAppResumed,
    });

    act(() => {
      vi.advanceTimersByTime(1_000);
      appStateRuntime.emit("background");
    });
    expect(client.heartbeats.at(-1)).toMatchObject({
      appVisible: false,
      appVisibilityChangedAt: new Date(START_MS + 1_000).toISOString(),
      lastActivityAt: new Date(START_MS).toISOString(),
    });

    act(() => {
      vi.advanceTimersByTime(3_000);
      appStateRuntime.emit("active");
    });
    expect(onAppResumed).toHaveBeenCalledExactlyOnceWith(3_000);
    expect(client.heartbeats.at(-1)).toMatchObject({
      appVisible: true,
      appVisibilityChangedAt: new Date(START_MS + 4_000).toISOString(),
      lastActivityAt: new Date(START_MS + 4_000).toISOString(),
    });

    hook.unmount();
  });

  it("records background time and resumes activity after the document becomes visible", () => {
    const onAppResumed = vi.fn<(awayMs: number) => void>();
    const client = new OfflineActivityClient("host-visibility");
    client.setConnectionState({ status: "connected" });
    const hook = renderActivity(client, {
      focusedAgentId: "agent-visibility",
      focusedTerminalId: null,
      onAppResumed,
    });

    act(() => {
      vi.advanceTimersByTime(2_500);
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(4_000);
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(onAppResumed).toHaveBeenCalledExactlyOnceWith(4_000);
    expect(client.heartbeats.at(-1)).toMatchObject({
      appVisible: true,
      appVisibilityChangedAt: new Date(START_MS + 6_500).toISOString(),
      lastActivityAt: new Date(START_MS + 6_500).toISOString(),
    });

    hook.unmount();
  });

  it("retries desktop activity after a failed idle read", async () => {
    platformRuntime.electron = true;
    desktopIdleRuntime.read.mockResolvedValueOnce(null).mockResolvedValueOnce(0);

    const client = new OfflineActivityClient("host-desktop-retry");
    client.setConnectionState({ status: "connected" });
    const hook = renderActivity(client, {
      focusedAgentId: "agent-desktop-retry",
      focusedTerminalId: null,
    });

    act(() => {
      vi.advanceTimersByTime(DESKTOP_IDLE_POLL_INTERVAL_MS);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(desktopIdleRuntime.read).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(DESKTOP_IDLE_POLL_INTERVAL_MS);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(desktopIdleRuntime.read).toHaveBeenCalledTimes(2);
    expect(client.heartbeats).toHaveLength(1);
    expect(client.heartbeats[0]?.lastActivityAt).toBe(new Date(START_MS).toISOString());

    hook.unmount();
  });

  it("does not apply a desktop idle result after the hook is destroyed", async () => {
    platformRuntime.electron = true;
    const idleRead = deferred<number>();
    desktopIdleRuntime.read.mockReturnValue(idleRead.promise);

    const client = new OfflineActivityClient("host-desktop");
    client.setConnectionState({ status: "connected" });
    const hook = renderActivity(client, {
      focusedAgentId: "agent-desktop",
      focusedTerminalId: null,
    });

    act(() => {
      vi.advanceTimersByTime(DESKTOP_IDLE_POLL_INTERVAL_MS);
    });
    expect(desktopIdleRuntime.read).toHaveBeenCalledTimes(1);

    hook.unmount();
    idleRead.resolve(0);
    await act(async () => {
      await idleRead.promise;
    });

    act(() => {
      vi.advanceTimersByTime(DESKTOP_IDLE_POLL_INTERVAL_MS * 2);
    });
    expect(desktopIdleRuntime.read).toHaveBeenCalledTimes(1);
    expect(client.heartbeats).toHaveLength(1);
  });

  it("removes DOM and connection listeners on unmount", () => {
    const client = new OfflineActivityClient("host-cleanup");
    client.setConnectionState({ status: "connected" });
    const hook = renderActivity(client, {
      focusedAgentId: "agent-cleanup",
      focusedTerminalId: null,
    });
    const initialHeartbeatCount = client.heartbeats.length;

    hook.unmount();
    act(() => {
      window.dispatchEvent(new Event("pointerdown"));
      client.setConnectionState({ status: "disconnected", reason: "closed" });
      client.setConnectionState({ status: "connected" });
      vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);
    });

    expect(client.heartbeats).toHaveLength(initialHeartbeatCount);
    expect(appStateRuntime.listeners.size).toBe(0);
  });
});
