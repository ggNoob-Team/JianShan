import type { BrowserProxyStatusSnapshot } from "./internal/proxy-manager.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface MemoryWindow {
  destroyed: boolean;
  sent: Array<{ event: string; payload: unknown }>;
  isDestroyed(): boolean;
  webContents: { send(event: string, payload: unknown): void };
}

interface MemoryHarness {
  windows: MemoryWindow[];
  handlers: Map<string, (...args: unknown[]) => unknown>;
  manager: {
    ensureHostProxy: ReturnType<typeof vi.fn>;
    updateHostProxyTarget: ReturnType<typeof vi.fn>;
    getHostProxyStatus: ReturnType<typeof vi.fn>;
    releaseHostProxy: ReturnType<typeof vi.fn>;
    disposeAll: ReturnType<typeof vi.fn>;
    isProxiedSession: ReturnType<typeof vi.fn>;
  };
  requestTicket(serverId: string): Promise<string>;
}

const readyStatus: BrowserProxyStatusSnapshot = {
  serverId: "remote-1",
  profilePartitions: { default: "persist:paseo-browser-host-1" },
  status: "ready",
  error: null,
  socksPort: 41234,
};

function createWindow(destroyed = false): MemoryWindow {
  const sent: Array<{ event: string; payload: unknown }> = [];
  return {
    destroyed,
    sent,
    isDestroyed: () => destroyed,
    webContents: {
      send(event, payload) {
        sent.push({ event, payload });
      },
    },
  };
}

async function createHarness(): Promise<MemoryHarness> {
  vi.resetModules();
  const windows = [createWindow(), createWindow(true), createWindow()];
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  let requestTicket: ((serverId: string) => Promise<string>) | undefined;
  const manager = {
    ensureHostProxy: vi.fn(async () => readyStatus),
    updateHostProxyTarget: vi.fn(),
    getHostProxyStatus: vi.fn((serverId: string) =>
      serverId === readyStatus.serverId ? readyStatus : null,
    ),
    releaseHostProxy: vi.fn(async () => undefined),
    disposeAll: vi.fn(async () => undefined),
    isProxiedSession: vi.fn(() => true),
  };

  vi.doMock("electron", () => ({
    BrowserWindow: { getAllWindows: () => windows },
    ipcMain: {
      handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
        handlers.set(channel, handler);
      }),
    },
    session: { fromPartition: vi.fn((partition: string) => ({ partition })) },
  }));
  vi.doMock("electron-log/main", () => ({ default: { info: vi.fn(), warn: vi.fn() } }));
  vi.doMock("./internal/proxy-manager.js", () => ({
    createBrowserProxyManager: vi.fn(
      (deps: {
        requestTicket: (serverId: string) => Promise<string>;
        onStatusChange: (status: BrowserProxyStatusSnapshot) => void;
      }) => {
        requestTicket = deps.requestTicket;
        deps.onStatusChange(readyStatus);
        return manager;
      },
    ),
  }));
  vi.doMock("./internal/target.js", () => ({
    parseBrowserProxyTarget: (raw: unknown) => {
      if (typeof raw === "string" && raw.startsWith("tcp://")) return raw;
      if (
        typeof raw === "object" &&
        raw !== null &&
        "via" in raw &&
        typeof raw.via === "string" &&
        "serverId" in raw &&
        typeof raw.serverId === "string"
      ) {
        return { via: raw.via, serverId: raw.serverId };
      }
      return null;
    },
  }));

  await import("./index.js");
  return {
    windows,
    handlers,
    manager,
    requestTicket(serverId) {
      if (!requestTicket) throw new Error("Ticket requester was not initialized");
      return requestTicket(serverId);
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("browser-proxy public Electron entry", () => {
  it("creates the manager, broadcasts only to live windows, registers IPC, and releases resources", async () => {
    const harness = await createHarness();
    const controller = (await import("./index.js")).createElectronBrowserProxyController();
    expect(controller.manager).toBe(harness.manager);

    controller.registerIpc();
    expect(harness.handlers.has("paseo:browser-proxy:ensure-host")).toBe(true);
    expect(harness.handlers.has("paseo:browser-proxy:release-host")).toBe(true);
    expect(harness.windows[0]!.sent).toEqual([
      { event: "paseo:event:browser-proxy-status", payload: readyStatus },
    ]);
    expect(harness.windows[1]!.sent).toEqual([]);
    expect(harness.windows[2]!.sent).toEqual([
      { event: "paseo:event:browser-proxy-status", payload: readyStatus },
    ]);

    const ensure = harness.handlers.get("paseo:browser-proxy:ensure-host")!;
    await expect(
      ensure({}, { serverId: "remote-1", target: "tcp://127.0.0.1:6767", profileSlug: "work" }),
    ).resolves.toEqual(readyStatus);
    expect(harness.manager.ensureHostProxy).toHaveBeenCalledWith({
      serverId: "remote-1",
      target: "tcp://127.0.0.1:6767",
      profileSlug: "work",
      forceReconnect: false,
    });

    const release = harness.handlers.get("paseo:browser-proxy:release-host")!;
    await release({}, "remote-1");
    expect(harness.manager.releaseHostProxy).toHaveBeenCalledWith("remote-1");

    await controller.dispose();
    expect(harness.manager.disposeAll).toHaveBeenCalledTimes(1);
    await controller.dispose();
    expect(harness.manager.disposeAll).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid IPC input and ignores invalid target or host updates", async () => {
    const harness = await createHarness();
    const controller = (await import("./index.js")).createElectronBrowserProxyController();
    controller.registerIpc();

    const ensure = harness.handlers.get("paseo:browser-proxy:ensure-host")!;
    await expect(ensure({}, { target: "tcp://127.0.0.1:6767" })).rejects.toThrow(
      "Invalid browser proxy ensure input",
    );
    await expect(ensure({}, { serverId: "remote-1", target: "not-a-target" })).rejects.toThrow(
      "Invalid browser proxy target",
    );
    await expect(
      ensure({}, { serverId: "remote-1", target: "tcp://127.0.0.1:6767", profileSlug: 42 }),
    ).rejects.toThrow("Invalid browser proxy profile");

    const update = harness.handlers.get("paseo:browser-proxy:update-target")!;
    await update({}, { serverId: "remote-1", target: "not-a-target" });
    await update({}, { serverId: 42, target: "tcp://127.0.0.1:6767" });
    expect(harness.manager.updateHostProxyTarget).not.toHaveBeenCalled();

    const status = harness.handlers.get("paseo:browser-proxy:get-status")!;
    expect(status({}, "")).toBeNull();
    expect(status({}, "remote-1")).toEqual(readyStatus);
  });

  it("fulfills renderer ticket requests, rejects all-renderer failures, and cancels pending work on dispose", async () => {
    const harness = await createHarness();
    const controller = (await import("./index.js")).createElectronBrowserProxyController();
    controller.registerIpc();

    const firstTicket = harness.requestTicket("remote-1");
    const firstRequest = harness.windows[0]!.sent.at(-1);
    const firstRequestId =
      firstRequest?.payload &&
      typeof firstRequest.payload === "object" &&
      "requestId" in firstRequest.payload &&
      typeof firstRequest.payload.requestId === "string"
        ? firstRequest.payload.requestId
        : null;
    expect(firstRequest?.event).toBe("paseo:event:browser-proxy-ticket-request");
    expect(firstRequestId).toEqual(expect.any(String));
    expect(firstRequest?.payload).toMatchObject({ serverId: "remote-1" });

    const deliver = harness.handlers.get("paseo:browser-proxy:deliver-ticket");
    if (
      !deliver ||
      !firstRequest?.payload ||
      typeof firstRequest.payload !== "object" ||
      !("requestId" in firstRequest.payload) ||
      typeof firstRequest.payload.requestId !== "string"
    ) {
      throw new Error("Missing first ticket request");
    }
    await deliver({}, { requestId: firstRequest.payload.requestId, ticket: "  minted-ticket  " });
    await expect(firstTicket).resolves.toBe("minted-ticket");

    const rejectedTicket = harness.requestTicket("remote-2");
    const rejectedRequest = harness.windows[0]!.sent.at(-1);
    if (
      !rejectedRequest?.payload ||
      typeof rejectedRequest.payload !== "object" ||
      !("requestId" in rejectedRequest.payload) ||
      typeof rejectedRequest.payload.requestId !== "string"
    ) {
      throw new Error("Missing rejected ticket request");
    }
    await deliver({}, { requestId: rejectedRequest.payload.requestId, error: "first failure" });
    await deliver({}, { requestId: rejectedRequest.payload.requestId, error: "second failure" });
    await expect(rejectedTicket).rejects.toThrow("second failure");

    const pendingTicket = harness.requestTicket("remote-3");
    await controller.dispose();
    await expect(pendingTicket).rejects.toThrow("Browser proxy shutting down");
    expect(harness.manager.disposeAll).toHaveBeenCalledTimes(1);
  });
});
