import type { PluginNotificationOpenHandler } from "@getpaseo/plugin/client";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";
import type { PluginNotificationOpenRegistry, PluginNotificationTarget } from "./notification-open";
import type { PluginCatalogStatus } from "./registry";
import type { InstalledPlugin } from "./types";

class MemoryPluginRegistry implements PluginNotificationOpenRegistry {
  private plugins: InstalledPlugin[] = [];
  private statuses = new Map<string, PluginCatalogStatus>();
  private listeners = new Set<() => void>();

  getSnapshot(): readonly InstalledPlugin[] {
    return this.plugins;
  }
  getCatalogStatus(serverId: string): PluginCatalogStatus {
    return this.statuses.get(serverId) ?? "loading";
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  listenerCount(): number {
    return this.listeners.size;
  }
  setStatus(serverId: string, status: PluginCatalogStatus): void {
    this.statuses.set(serverId, status);
    for (const listener of this.listeners) listener();
  }
  install(installed: InstalledPlugin): void {
    this.plugins = [
      ...this.plugins.filter(
        (entry) => !(entry.serverId === installed.serverId && entry.id === installed.id),
      ),
      installed,
    ];
    for (const listener of this.listeners) listener();
  }
}

const installations: InstalledPlugin[] = [];

function plugin(
  serverId: string,
  pluginId: string,
  handler: PluginNotificationOpenHandler,
): InstalledPlugin {
  const installed = createInstalledPlugin(serverId);
  installed.id = pluginId;
  installed.notificationOpenHandlers = [handler];
  installations.push(installed);
  return installed;
}

function target(overrides: Partial<PluginNotificationTarget> = {}): PluginNotificationTarget {
  return {
    kind: "plugin",
    serverId: "srv-memory",
    pluginId: "plugin-memory",
    notificationId: "notification-1",
    ...overrides,
  };
}

Object.assign(globalThis, { indexedDB, IDBKeyRange });
const { openPluginNotification } = await import("./notification-open");
const { createInstalledPlugin, disposeInstalledPlugin } = await import("@/test/installed-plugin");
beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
  vi.useRealTimers();
  for (const installed of installations.splice(0)) await disposeInstalledPlugin(installed);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

describe("openPluginNotification upstream AI70 Wave264", () => {
  it("waits for a loading catalog, invokes the plugin when it becomes available, and unsubscribes", async () => {
    const registry = new MemoryPluginRegistry();
    const opened: string[] = [];
    const pending = openPluginNotification(target({ data: { task: "42" } }), {
      registry,
      timeoutMs: 5_000,
      openAgent: () => undefined,
      openWorkspace: () => undefined,
      openRoute: (route) => opened.push(route),
    });
    expect(registry.listenerCount()).toBe(1);

    registry.install(
      plugin("srv-memory", "plugin-memory", ({ event }) => {
        opened.push(String(event.data?.task));
      }),
    );
    registry.setStatus("srv-memory", "ready");
    await pending;

    expect(opened).toEqual(["42"]);
    expect(registry.listenerCount()).toBe(0);
  });

  it("falls back after timeout, removes the catalog listener, and ignores a late installation", async () => {
    const registry = new MemoryPluginRegistry();
    const routes: string[] = [];
    const handler = vi.fn<PluginNotificationOpenHandler>();
    const pending = openPluginNotification(
      target({ open: { type: "workspace", workspaceId: "workspace-1" } }),
      {
        registry,
        timeoutMs: 100,
        openAgent: () => undefined,
        openWorkspace: ({ workspaceId }) => {
          routes.push(workspaceId);
        },
        openRoute: (route) => routes.push(route),
      },
    );
    expect(registry.listenerCount()).toBe(1);
    vi.advanceTimersByTime(100);
    await pending;
    expect(routes).toEqual(["workspace-1"]);
    expect(registry.listenerCount()).toBe(0);

    registry.install(plugin("srv-memory", "plugin-memory", handler));
    expect(handler).not.toHaveBeenCalled();
  });

  it("switches from loading to error before timeout and uses declarative recovery immediately", async () => {
    const registry = new MemoryPluginRegistry();
    const routes: string[] = [];
    const pending = openPluginNotification(target(), {
      registry,
      timeoutMs: 5_000,
      openAgent: () => undefined,
      openWorkspace: () => undefined,
      openRoute: (route) => routes.push(route),
    });
    registry.setStatus("srv-memory", "error");
    await pending;

    expect(routes).toEqual(["/h/srv-memory"]);
    expect(registry.listenerCount()).toBe(0);
    vi.advanceTimersByTime(5_000);
    expect(routes).toHaveLength(1);
  });

  it("uses a registered handler instead of fallback and preserves immutable event data", async () => {
    const registry = new MemoryPluginRegistry();
    registry.setStatus("srv-memory", "ready");
    const received: unknown[] = [];
    const handler: PluginNotificationOpenHandler = ({ event }) => {
      received.push(event);
      expect(Object.isFrozen(event)).toBe(true);
      expect(Object.isFrozen(event.data)).toBe(true);
    };
    registry.install(plugin("srv-memory", "plugin-memory", handler));
    const fallback = vi.fn();

    await openPluginNotification(target({ data: { nested: { value: "original" } } }), {
      registry,
      openAgent: () => undefined,
      openWorkspace: () => undefined,
      openRoute: fallback,
    });

    expect(received).toHaveLength(1);
    expect(fallback).not.toHaveBeenCalled();
  });
});
