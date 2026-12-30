import { readFile } from "node:fs/promises";
import path from "node:path";
import { createTempDir } from "../../test-utils/temp-dir.js";
import pino from "pino";
import { describe, expect, test } from "vitest";
import type { HubExecutionAgents } from "./daemon-executions.js";
import {
  HubRelationshipController,
  type HubRelationshipClock,
  type ScheduledRelationshipTask,
} from "./relationship-controller.js";
import type {
  HubEnrollment,
  HubEnrollmentResult,
  HubRelationshipRemote,
  HubSocketConnection,
  HubSocketCredentials,
  HubSocketEvents,
} from "./relationship-remote.js";
import type { WebSocketLike } from "../websocket-server.js";

class MemorySocket implements HubSocketConnection {
  closeCount = 0;

  close(): void {
    this.closeCount += 1;
  }
}

class MemoryRemote implements HubRelationshipRemote {
  readonly enrollments: HubEnrollment[] = [];
  readonly sockets: Array<{ events: HubSocketEvents; socket: MemorySocket }> = [];
  permissionsResponse: string[] | null = null;

  async enroll(input: HubEnrollment): Promise<HubEnrollmentResult> {
    this.enrollments.push({ ...input, permissions: input.permissions.slice() });
    return {
      daemonId: input.daemonId,
      permissions: input.permissions.slice(),
      webSocketUrl: "wss://hub.test/daemon",
    };
  }

  async updatePermissions(input: { permissions: string[] }): Promise<{ permissions: string[] }> {
    return { permissions: this.permissionsResponse?.slice() ?? input.permissions.slice() };
  }

  async revoke(): Promise<void> {}

  openSocket(_input: HubSocketCredentials, events: HubSocketEvents): HubSocketConnection {
    const socket = new MemorySocket();
    this.sockets.push({ events, socket });
    return socket;
  }
}

class MemoryClock implements HubRelationshipClock {
  private readonly tasks: Array<{ cancelled: boolean; task: () => void }> = [];
  now(): Date {
    return new Date("2026-12-28T00:00:00.000Z");
  }
  schedule(_delayMs: number, task: () => void): ScheduledRelationshipTask {
    const entry = { cancelled: false, task };
    this.tasks.push(entry);
    return { cancel: () => (entry.cancelled = true) };
  }
  runNext(): void {
    const entry = this.tasks.shift();
    if (!entry) throw new Error("No scheduled task");
    if (!entry.cancelled) entry.task();
  }
  pending(): number {
    return this.tasks.filter((entry) => !entry.cancelled).length;
  }
}

function createWebSocket(): WebSocketLike {
  return {
    readyState: 1,
    bufferedAmount: 0,
    send: () => undefined,
    close: () => undefined,
    on: () => undefined,
    once: () => undefined,
  };
}

function agents(onInvalidate: () => void): HubExecutionAgents {
  return {
    create: async () => {
      throw new Error("not used");
    },
    control: async () => undefined,
    subscribe: () => () => undefined,
    invalidateAuthority: async () => onInvalidate(),
  };
}

describe("Hub relationship permission and failure cleanup", () => {
  test("updates attached authority only after a matching Hub response and leaves local state on mismatch", async () => {
    const home = await createTempDir("paseo-hub-lanex70g-");
    const remote = new MemoryRemote();
    const clock = new MemoryClock();
    const updates: Array<{ principalId: string; permissions: readonly string[] }> = [];
    let invalidations = 0;
    const controller = new HubRelationshipController({
      paseoHome: home,
      hostname: "test-daemon",
      serverId: "srv-lanex70g",
      daemonKeyFingerprint: "public-key",
      logger: pino({ level: "silent" }),
      remote,
      clock,
      retryPolicy: { delay: () => 1 },
      attachSocket: async () => undefined,
      updateAttachedPermissions: (principalId, permissions) => {
        updates.push({ principalId, permissions });
      },
      createExecutionAgents: () => agents(() => (invalidations += 1)),
    });

    try {
      await controller.connect({
        hubUrl: "https://hub.test",
        token: "token",
        permissions: ["hub.execute"],
        callerPermissions: () => ["hub.execute", "access.manage", "daemon.read"],
      });
      remote.sockets[0]!.events.connected(createWebSocket(), "session-v1");
      expect(controller.status()).toMatchObject({
        state: "connected",
        permissions: ["hub.execute"],
      });

      const updated = await controller.updatePermissions({
        grant: ["access.manage"],
        revoke: [],
        callerPermissions: () => ["hub.execute", "access.manage", "daemon.read"],
      });
      expect(updated.permissions).toEqual(["hub.execute", "access.manage"]);
      expect(updates).toHaveLength(1);
      expect(updates[0]!.permissions).toEqual(["hub.execute", "access.manage"]);
      const persisted = JSON.parse(
        await readFile(path.join(home, "hub-relationship.json"), "utf8"),
      ) as {
        relationship: { permissions: string[] };
      };
      expect(persisted.relationship.permissions).toEqual(["hub.execute", "access.manage"]);

      remote.permissionsResponse = ["hub.execute"];
      await expect(
        controller.updatePermissions({
          grant: ["daemon.read"],
          revoke: [],
          callerPermissions: () => ["hub.execute", "access.manage", "daemon.read"],
        }),
      ).rejects.toThrow("Hub permission response did not match the local grant");
      expect(controller.status().permissions).toEqual(["hub.execute", "access.manage"]);
      expect(updates).toHaveLength(1);
    } finally {
      await controller.stop();
      expect(invalidations).toBe(1);
      expect(clock.pending()).toBe(0);
    }
  });

  test("force disconnect fences a late socket callback and removes local authority without revocation", async () => {
    const home = await createTempDir("paseo-hub-lanex70g-force-");
    const remote = new MemoryRemote();
    let invalidations = 0;
    const controller = new HubRelationshipController({
      paseoHome: home,
      hostname: "test-daemon",
      serverId: "srv-lanex70g-force",
      daemonKeyFingerprint: "public-key",
      logger: pino({ level: "silent" }),
      remote,
      attachSocket: async () => undefined,
      updateAttachedPermissions: () => undefined,
      createExecutionAgents: () => agents(() => (invalidations += 1)),
    });

    try {
      await controller.connect({
        hubUrl: "https://hub.test",
        token: "token",
        permissions: [],
        callerPermissions: () => ["hub.execute", "access.manage", "daemon.read"],
      });
      const oldEvents = remote.sockets[0]!.events;
      const disconnected = await controller.disconnect({ force: true });
      expect(disconnected).toEqual({ status: controller.status() });
      expect(disconnected.status).toMatchObject({ state: "not_connected", hubOrigin: null });
      expect(remote.sockets).toHaveLength(1);
      oldEvents.connected(createWebSocket(), "session-v1");
      expect(controller.status()).toMatchObject({ state: "not_connected", hubOrigin: null });
      expect(invalidations).toBe(0);
    } finally {
      await controller.stop();
    }
  });
});
