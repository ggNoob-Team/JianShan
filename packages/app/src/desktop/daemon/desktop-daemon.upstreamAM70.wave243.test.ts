import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopDaemonStatus, OpenLocalTransportSessionInput } from "./desktop-daemon";

interface MemoryDesktopHost {
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

interface MemoryHarness {
  desktop: MemoryDesktopHost;
  calls: Array<{ command: string; args?: Record<string, unknown> }>;
  setResult: (result: unknown) => void;
  setInvokeAvailable: (available: boolean) => void;
  setConfirmation: (confirmed: boolean) => void;
}

const status: DesktopDaemonStatus = {
  serverId: "desktop-wave243",
  status: "running",
  listen: "127.0.0.1:6767",
  ownerEndpoint: "127.0.0.1:6767",
  hostname: "desktop-memory",
  pid: 2430,
  home: "/memory/paseo-home",
  version: "0.22.4",
  desktopManaged: true,
  ownedByDesktop: true,
  startedAt: "2026-12-30T00:00:00.000Z",
  adminUrl: "http://127.0.0.1:6767/admin",
  error: null,
};

async function createHarness(): Promise<MemoryHarness> {
  vi.resetModules();
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  let result: unknown = status;
  let invokeAvailable = true;
  let confirmation = false;
  const desktop: MemoryDesktopHost = {};
  const invoke = async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
    calls.push({ command, ...(args ? { args } : {}) });
    if (!invokeAvailable) throw new Error("Desktop invoke unavailable");
    return result;
  };
  desktop.invoke = invoke;

  vi.doMock("@/desktop/host", () => ({
    getDesktopHost: () => desktop,
    isElectronRuntime: () => true,
  }));
  vi.doMock("@/desktop/electron/invoke", () => ({ invokeDesktopCommand: invoke }));
  vi.doMock("@/i18n/i18next", () => ({ i18n: { t: (key: string) => key } }));
  vi.doMock("@/utils/confirm-dialog", () => ({
    confirmDialog: vi.fn(async () => confirmation),
  }));

  return {
    desktop,
    calls,
    setResult(next) {
      result = next;
    },
    setInvokeAvailable(available) {
      invokeAvailable = available;
    },
    setConfirmation(confirmed) {
      confirmation = confirmed;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("desktop daemon Wave243 lifecycle bridge", () => {
  it("projects lifecycle state, asks before stopping, and releases through the bridge commands", async () => {
    const harness = await createHarness();
    const desktopDaemon = await import("./desktop-daemon");

    expect(desktopDaemon.shouldUseDesktopDaemon()).toBe(true);
    expect(await desktopDaemon.startDesktopDaemon()).toEqual(status);
    expect(await desktopDaemon.stopDesktopDaemon("restart")).toEqual(status);
    expect(await desktopDaemon.restartDesktopDaemon()).toEqual(status);

    harness.setConfirmation(false);
    await expect(desktopDaemon.confirmAndStopDesktopDaemon()).resolves.toBeNull();
    harness.setConfirmation(true);
    await expect(desktopDaemon.confirmAndStopDesktopDaemon()).resolves.toEqual(status);

    expect(harness.calls).toEqual([
      { command: "start_desktop_daemon" },
      { command: "stop_desktop_daemon", args: { reason: "restart" } },
      { command: "restart_desktop_daemon" },
      { command: "desktop_daemon_status" },
      { command: "desktop_daemon_status" },
      {
        command: "stop_desktop_daemon",
        args: { reason: "manual_ipc", pid: status.pid, startedAt: status.startedAt },
      },
    ]);
  });

  it("normalizes unavailable bridge errors and preserves diagnostic projections", async () => {
    const harness = await createHarness();
    const desktopDaemon = await import("./desktop-daemon");
    harness.setInvokeAvailable(false);

    await expect(desktopDaemon.getDesktopDaemonStatus()).rejects.toThrow(
      "Desktop invoke unavailable",
    );
    await expect(desktopDaemon.getDesktopAppLogs()).rejects.toThrow("Desktop invoke unavailable");

    harness.setInvokeAvailable(true);
    harness.setResult({
      platform: "linux",
      currentVersion: "1.0.0",
      targetVersion: "  ",
      targetVersionError: "  failed to resolve  ",
      shipItDirectory: null,
      state: { path: "state.json", exists: true, modifiedAt: "", contents: "saved", error: "" },
      stdout: null,
      stderr: { path: "stderr.log", exists: false, modifiedAt: null, contents: "", error: "bad" },
    });
    await expect(desktopDaemon.getDesktopUpdaterDiagnostics()).resolves.toEqual({
      platform: "linux",
      currentVersion: "1.0.0",
      targetVersion: null,
      targetVersionError: "  failed to resolve  ",
      shipItDirectory: null,
      state: {
        path: "state.json",
        exists: true,
        modifiedAt: null,
        contents: "saved",
        error: null,
      },
      stdout: null,
      stderr: {
        path: "stderr.log",
        exists: false,
        modifiedAt: null,
        contents: "",
        error: "bad",
      },
    });

    harness.setResult("running");
    await expect(desktopDaemon.getCliDaemonStatus()).resolves.toBe("running");
    harness.setResult({ installed: true });
    await expect(desktopDaemon.installCli()).resolves.toEqual({ installed: true });
    await expect(desktopDaemon.uninstallCli()).resolves.toEqual({ installed: true });
  });

  it("keeps local transport sessions scoped and releases them with the expected payload", async () => {
    const harness = await createHarness();
    const desktopDaemon = await import("./desktop-daemon");
    const target: OpenLocalTransportSessionInput = {
      sessionId: "session-wave243",
      target: { transportType: "socket", transportPath: "/tmp/paseo.sock", serverId: "srv" },
    };

    await desktopDaemon.openLocalTransportSession(target);
    await desktopDaemon.sendLocalTransportMessage({
      sessionId: target.sessionId,
      text: "hello",
      binaryBase64: "AQI=",
    });
    await desktopDaemon.sendLocalTransportMessage({ sessionId: target.sessionId });
    await desktopDaemon.closeLocalTransportSession(target.sessionId);

    expect(harness.calls).toEqual([
      { command: "open_local_daemon_transport", args: target },
      {
        command: "send_local_daemon_transport_message",
        args: { sessionId: target.sessionId, text: "hello", binaryBase64: "AQI=" },
      },
      {
        command: "send_local_daemon_transport_message",
        args: { sessionId: target.sessionId },
      },
      {
        command: "close_local_daemon_transport",
        args: { sessionId: target.sessionId },
      },
    ]);
  });
});
