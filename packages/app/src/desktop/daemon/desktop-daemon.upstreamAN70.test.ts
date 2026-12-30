import type { DesktopDaemonStatus, LocalTransportEventHandler } from "./desktop-daemon";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface MemoryEventHandler {
  (payload: unknown): void;
}

interface MemoryDesktopEvents {
  on?: (event: string, handler: MemoryEventHandler) => Promise<() => void>;
}

interface MemoryDesktopHost {
  events?: MemoryDesktopEvents;
}

interface MemoryHarness {
  desktop: MemoryDesktopHost;
  emit(payload: unknown): void;
  failRegistration(error: Error): void;
  clearRegistrationFailure(): void;
  setCommandResult(result: unknown): void;
  failCommand(error: Error): void;
  clearCommandFailure(): void;
  commandCalls: string[];
  cleanupCalls: number;
}

const runningStatus: DesktopDaemonStatus = {
  serverId: "desktop-daemon",
  status: "running",
  listen: "127.0.0.1:6767",
  ownerEndpoint: "127.0.0.1:6767",
  hostname: "devbox",
  pid: 4321,
  home: "/tmp/paseo-home",
  version: "0.22.4",
  desktopManaged: true,
  ownedByDesktop: true,
  startedAt: "2026-12-29T12:00:00.000Z",
  adminUrl: "http://127.0.0.1:6767/admin",
  error: null,
};

async function createHarness(): Promise<MemoryHarness> {
  vi.resetModules();

  const commandCalls: string[] = [];
  const handlers = new Map<string, MemoryEventHandler>();
  let registrationFailure: Error | null = null;
  let commandFailure: Error | null = null;
  let commandResult: unknown = runningStatus;
  let cleanupCalls = 0;

  const desktop: MemoryDesktopHost = {
    events: {
      on: async (event, handler) => {
        if (registrationFailure) {
          throw registrationFailure;
        }
        handlers.set(event, handler);
        let cleaned = false;
        return () => {
          if (cleaned) return;
          cleaned = true;
          cleanupCalls += 1;
          if (handlers.get(event) === handler) {
            handlers.delete(event);
          }
        };
      },
    },
  };

  vi.doMock("@/desktop/host", () => ({
    getDesktopHost: () => desktop,
    isElectronRuntime: () => true,
  }));
  vi.doMock("@/desktop/electron/invoke", () => ({
    invokeDesktopCommand: vi.fn(async (command: string) => {
      commandCalls.push(command);
      if (commandFailure) {
        throw commandFailure;
      }
      return commandResult;
    }),
  }));
  vi.doMock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
  vi.doMock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => false) }));

  return {
    desktop,
    emit(payload) {
      handlers.get("local-daemon-transport-event")?.(payload);
    },
    failRegistration(error) {
      registrationFailure = error;
    },
    clearRegistrationFailure() {
      registrationFailure = null;
    },
    setCommandResult(result) {
      commandResult = result;
    },
    failCommand(error) {
      commandFailure = error;
    },
    clearCommandFailure() {
      commandFailure = null;
    },
    commandCalls,
    get cleanupCalls() {
      return cleanupCalls;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("desktop daemon Electron bridge", () => {
  it("subscribes to normalized transport state and performs idempotent in-memory cleanup", async () => {
    const harness = await createHarness();
    const { listenToLocalTransportEvents } = await import("./desktop-daemon");
    const events: Parameters<LocalTransportEventHandler>[0][] = [];

    const cleanup = await listenToLocalTransportEvents((event) => {
      events.push(event);
    });

    harness.emit({
      sessionId: " session-1 ",
      kind: "message",
      text: "hello",
      binaryBase64: "AQI=",
      code: 1000,
      reason: " done ",
      error: " ignored for message",
    });
    harness.emit({ notAnEvent: true });
    expect(events).toEqual([
      {
        sessionId: " session-1 ",
        kind: "message",
        text: "hello",
        binaryBase64: "AQI=",
        code: 1000,
        reason: " done ",
        error: " ignored for message",
      },
      {
        sessionId: "",
        kind: "error",
        text: null,
        binaryBase64: null,
        code: null,
        reason: null,
        error: null,
      },
    ]);

    cleanup();
    cleanup();
    harness.emit({ sessionId: "session-1", kind: "close", reason: "after cleanup" });
    expect(events).toHaveLength(2);
    expect(harness.cleanupCalls).toBe(1);
  });

  it("rejects an unavailable or refused event bridge, then recovers on the next registration", async () => {
    const harness = await createHarness();
    const { listenToLocalTransportEvents } = await import("./desktop-daemon");
    const firstFailure = new Error("event bridge refused");
    harness.failRegistration(firstFailure);

    await expect(listenToLocalTransportEvents(() => {})).rejects.toThrow("event bridge refused");

    harness.clearRegistrationFailure();
    const received: string[] = [];
    const cleanup = await listenToLocalTransportEvents((event) => {
      received.push(`${event.sessionId}:${event.kind}`);
    });
    harness.emit({ sessionId: "recovered", kind: "open" });
    expect(received).toEqual(["recovered:open"]);

    cleanup();
    harness.desktop.events = {};
    await expect(listenToLocalTransportEvents(() => {})).rejects.toThrow(
      "Desktop events API is unavailable.",
    );
  });

  it("recovers from a daemon status command failure and rejects malformed status responses", async () => {
    const harness = await createHarness();
    const { getDesktopDaemonStatus } = await import("./desktop-daemon");
    const commandFailure = new Error("daemon status unavailable");
    harness.failCommand(commandFailure);

    await expect(getDesktopDaemonStatus()).rejects.toThrow("daemon status unavailable");

    harness.clearCommandFailure();
    harness.setCommandResult({
      ...runningStatus,
      status: "stopping",
      pid: "not-a-number",
      startedAt: "",
      adminUrl: "",
      error: "  daemon is stopping  ",
    });
    await expect(getDesktopDaemonStatus()).resolves.toEqual({
      ...runningStatus,
      status: "stopped",
      pid: null,
      startedAt: "",
      adminUrl: null,
      error: "  daemon is stopping  ",
    });

    harness.setCommandResult(null);
    await expect(getDesktopDaemonStatus()).rejects.toThrow(
      "Unexpected desktop daemon status response.",
    );
    expect(harness.commandCalls).toEqual([
      "desktop_daemon_status",
      "desktop_daemon_status",
      "desktop_daemon_status",
    ]);
  });
});
