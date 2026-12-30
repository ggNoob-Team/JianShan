import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceScriptRuntimeStore } from "./workspace-script-runtime-store.js";
import { ScriptHealthMonitor, type ScriptHealthEntry } from "./script-health-monitor.js";

const boundary = vi.hoisted(() => ({
  sockets: [] as MemoryProbeSocket[],
  connectToLocalService: vi.fn<(port: number) => MemoryProbeSocket>(),
}));
vi.mock("./local-service-connection.js", () => ({
  connectToLocalService: boundary.connectToLocalService,
}));

class MemoryProbeSocket extends EventEmitter {
  readonly port: number;
  timeoutMs: number | null = null;
  destroyed = false;

  constructor(port: number) {
    super();
    this.port = port;
  }

  setTimeout(timeoutMs: number): this {
    this.timeoutMs = timeoutMs;
    return this;
  }

  destroy(): this {
    this.destroyed = true;
    return this;
  }
}

function register(
  store: WorkspaceScriptRuntimeStore,
  workspaceId: string,
  scriptName: string,
  port: number,
): void {
  store.set({
    workspaceId,
    scriptName,
    type: "service",
    lifecycle: "running",
    terminalId: `term-${scriptName}`,
    exitCode: null,
    port,
  });
}

async function nextPoll(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  boundary.sockets.length = 0;
  boundary.connectToLocalService.mockImplementation((port) => {
    const socket = new MemoryProbeSocket(port);
    boundary.sockets.push(socket);
    return socket;
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ScriptHealthMonitor upstream AI70 Wave249", () => {
  it("keeps services pending through grace, then emits one healthy snapshot after a probe connects", async () => {
    const store = new WorkspaceScriptRuntimeStore();
    register(store, "workspace-1", "api", 4100);
    const changes: Array<{ workspaceId: string; scripts: ScriptHealthEntry[] }> = [];
    const monitor = new ScriptHealthMonitor({
      runtimeStore: store,
      onChange: (workspaceId, scripts) => changes.push({ workspaceId, scripts }),
      pollIntervalMs: 100,
      probeTimeoutMs: 20,
      graceMs: 200,
    });

    expect(monitor.getHealthForScript("workspace-1", "api")).toBe("pending");
    monitor.start();
    monitor.start();
    await nextPoll(100);
    expect(boundary.sockets).toHaveLength(0);
    await nextPoll(100);
    expect(boundary.sockets).toHaveLength(1);
    boundary.sockets[0]?.emit("connect");
    await nextPoll(0);

    expect(monitor.getHealthForScript("workspace-1", "api")).toBe("healthy");
    expect(changes).toEqual([
      {
        workspaceId: "workspace-1",
        scripts: [{ scriptName: "api", port: 4100, health: "healthy" }],
      },
    ]);
    monitor.stop();
  });

  it("requires the failure threshold, emits unhealthy once, and recovers on a later connect", async () => {
    const store = new WorkspaceScriptRuntimeStore();
    register(store, "workspace-1", "api", 4101);
    const changes: ScriptHealthEntry[][] = [];
    const monitor = new ScriptHealthMonitor({
      runtimeStore: store,
      onChange: (_workspaceId, scripts) => changes.push(scripts),
      pollIntervalMs: 100,
      probeTimeoutMs: 20,
      graceMs: 0,
      failuresBeforeStopped: 2,
    });
    monitor.start();

    await nextPoll(100);
    boundary.sockets.at(-1)?.emit("connect");
    await nextPoll(0);
    expect(monitor.getHealthForScript("workspace-1", "api")).toBe("healthy");

    await nextPoll(100);
    boundary.sockets.at(-1)?.emit("error", new Error("refused"));
    await nextPoll(0);
    expect(monitor.getHealthForScript("workspace-1", "api")).toBe("healthy");
    await nextPoll(100);
    boundary.sockets.at(-1)?.emit("timeout");
    await nextPoll(0);
    expect(monitor.getHealthForScript("workspace-1", "api")).toBe("unhealthy");
    expect(changes).toHaveLength(2);

    await nextPoll(100);
    boundary.sockets.at(-1)?.emit("connect");
    await nextPoll(0);
    expect(monitor.getHealthForScript("workspace-1", "api")).toBe("healthy");
    expect(changes).toHaveLength(3);
    expect(changes.at(-1)).toEqual([{ scriptName: "api", port: 4101, health: "healthy" }]);
    expect(boundary.sockets.every((socket) => socket.destroyed)).toBe(true);
    monitor.stop();
  });

  it("deduplicates unchanged invalidation snapshots and prunes removed services", async () => {
    const store = new WorkspaceScriptRuntimeStore();
    register(store, "workspace-1", "api", 4102);
    const onChange = vi.fn<(workspaceId: string, scripts: ScriptHealthEntry[]) => void>();
    const monitor = new ScriptHealthMonitor({ runtimeStore: store, onChange, graceMs: 10_000 });

    expect(monitor.getHealthForScript("workspace-1", "api")).toBe("pending");
    monitor.invalidateWorkspace("workspace-1");
    monitor.invalidateWorkspace("workspace-1");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith("workspace-1", [
      { scriptName: "api", port: 4102, health: "pending" },
    ]);

    store.remove({ workspaceId: "workspace-1", scriptName: "api" });
    expect(monitor.getHealthForScript("workspace-1", "api")).toBeNull();
    monitor.invalidateWorkspace("workspace-1");
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith("workspace-1", []);
  });

  it("stops its interval and ignores invalid runtimes without probing them", async () => {
    const store = new WorkspaceScriptRuntimeStore();
    store.set({
      workspaceId: "workspace-1",
      scriptName: "bad",
      type: "service",
      lifecycle: "stopped",
      terminalId: "term-bad",
      exitCode: 0,
      port: null,
    });
    const onChange = vi.fn();
    const monitor = new ScriptHealthMonitor({
      runtimeStore: store,
      onChange,
      pollIntervalMs: 100,
      graceMs: 0,
    });
    expect(monitor.getHealthForScript("workspace-1", "bad")).toBeNull();
    monitor.start();
    monitor.stop();
    await nextPoll(500);
    expect(boundary.sockets).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
  });
});
