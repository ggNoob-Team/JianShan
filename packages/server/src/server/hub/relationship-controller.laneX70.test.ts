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
  closed = false;

  close(): void {
    this.closed = true;
  }
}

class MemoryHubRemote implements HubRelationshipRemote {
  readonly enrollments: HubEnrollment[] = [];
  readonly sockets: Array<{
    credentials: HubSocketCredentials;
    events: HubSocketEvents;
    socket: MemorySocket;
  }> = [];

  async enroll(input: HubEnrollment): Promise<HubEnrollmentResult> {
    this.enrollments.push({ ...input, permissions: input.permissions.slice() });
    return {
      daemonId: input.daemonId,
      permissions: input.permissions.slice(),
      webSocketUrl: "wss://hub.test/daemon",
    };
  }

  async updatePermissions(input: { permissions: string[] }): Promise<{ permissions: string[] }> {
    return { permissions: input.permissions.slice() };
  }

  async revoke(): Promise<void> {}

  openSocket(credentials: HubSocketCredentials, events: HubSocketEvents): HubSocketConnection {
    const socket = new MemorySocket();
    this.sockets.push({ credentials, events, socket });
    return socket;
  }
}

class MemoryClock implements HubRelationshipClock {
  private readonly tasks: Array<{ cancelled: boolean; task: () => void }> = [];
  private readonly current = new Date("2026-12-28T00:00:00.000Z");

  now(): Date {
    return this.current;
  }

  schedule(_delayMs: number, task: () => void): ScheduledRelationshipTask {
    const scheduled = { cancelled: false, task };
    this.tasks.push(scheduled);
    return { cancel: () => (scheduled.cancelled = true) };
  }

  pending(): number {
    return this.tasks.filter((entry) => !entry.cancelled).length;
  }

  runNext(): void {
    const next = this.tasks.shift();
    if (!next) throw new Error("No scheduled relationship task");
    if (!next.cancelled) next.task();
  }
}

function memoryWebSocket(): WebSocketLike {
  return {
    readyState: 1,
    bufferedAmount: 0,
    send: () => undefined,
    close: () => undefined,
    on: () => undefined,
    once: () => undefined,
  };
}

function executionAgents(onInvalidate: () => void): HubExecutionAgents {
  return {
    create: async () => {
      throw new Error("Unexpected execution creation");
    },
    control: async () => undefined,
    subscribe: () => () => undefined,
    invalidateAuthority: async () => onInvalidate(),
  };
}

describe("Hub relationship lifecycle state", () => {
  test("recovers a dropped socket and then records a terminal Hub revocation", async () => {
    const home = await createTempDir("paseo-hub-lane-x70-");
    const remote = new MemoryHubRemote();
    const clock = new MemoryClock();
    let invalidations = 0;
    const controller = new HubRelationshipController({
      paseoHome: home,
      hostname: "offline-test-daemon",
      serverId: "server-lane-x70",
      daemonKeyFingerprint: "public-key",
      logger: pino({ level: "silent" }),
      remote,
      clock,
      retryPolicy: { delay: () => 1 },
      attachSocket: async () => undefined,
      updateAttachedPermissions: () => undefined,
      createExecutionAgents: () => executionAgents(() => (invalidations += 1)),
    });

    try {
      await controller.connect({
        hubUrl: "https://hub.test/",
        token: "offline-test-token",
        permissions: ["hub.execute"],
        callerPermissions: () => ["hub.execute", "access.manage"],
      });
      const daemonId = controller.status().daemonId;
      expect(daemonId).toEqual(expect.any(String));
      expect(controller.status()).toMatchObject({
        state: "connecting",
        daemonId,
        hubOrigin: "https://hub.test",
        permissions: ["hub.execute"],
      });
      expect(remote.enrollments).toHaveLength(1);
      expect(remote.sockets).toHaveLength(1);

      remote.sockets[0]!.events.connected(memoryWebSocket(), "session-v1");
      expect(controller.status()).toMatchObject({
        state: "connected",
        daemonId,
        connectedAt: "2026-12-28T00:00:00.000Z",
        lastError: null,
      });

      remote.sockets[0]!.events.closed(1006);
      expect(controller.status()).toMatchObject({
        state: "reconnecting",
        daemonId,
        hubOrigin: "https://hub.test",
      });
      expect(clock.pending()).toBe(1);

      clock.runNext();
      expect(remote.sockets).toHaveLength(2);
      expect(controller.status()).toMatchObject({ state: "reconnecting", daemonId });
      remote.sockets[1]!.events.connected(memoryWebSocket(), "session-v1");
      expect(controller.status()).toMatchObject({
        state: "connected",
        daemonId,
        lastError: null,
      });

      remote.sockets[1]!.events.closed(4403);
      expect(controller.status()).toMatchObject({
        state: "revoked",
        daemonId,
        hubOrigin: "https://hub.test",
        lastError: "Hub revoked this relationship",
      });
      expect(controller.status().permissions).toEqual(["hub.execute"]);
      expect(clock.pending()).toBe(0);
      expect(invalidations).toBe(1);
      expect(
        JSON.parse(await readFile(path.join(home, "hub-relationship.json"), "utf8")),
      ).toMatchObject({
        state: "revoked",
        relationship: { daemonId },
        reason: "Hub revoked this relationship",
      });
    } finally {
      await controller.stop();
    }
  });
});
