import { createTempDir } from "../../test-utils/temp-dir.js";
import type { WebSocketLike } from "../websocket-server.js";
import { OWNER_PERMISSIONS } from "../authorization/index.js";
import type { HubExecutionAgents } from "./daemon-executions.js";
import {
  HubRelationshipController,
  type HubRelationshipClock,
  type HubRelationshipRetryPolicy,
  type ScheduledRelationshipTask,
} from "./relationship-controller.js";
import type {
  HubEnrollment,
  HubEnrollmentResult,
  HubPermissionUpdate,
  HubRelationshipRemote,
  HubRevocation,
  HubSocketConnection,
  HubSocketCredentials,
  HubSocketEvents,
} from "./relationship-remote.js";
import pino from "pino";
import { describe, expect, it } from "vitest";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

class MemoryClock implements HubRelationshipClock, HubRelationshipRetryPolicy {
  readonly delays: number[] = [];
  private readonly tasks: Array<{ cancelled: boolean; task: () => void }> = [];
  private readonly current = new Date("2026-07-13T00:00:00.000Z");

  now(): Date {
    return this.current;
  }

  delay(attempt: number): number {
    this.delays.push(attempt);
    return attempt + 1;
  }

  schedule(_delayMs: number, task: () => void): ScheduledRelationshipTask {
    const scheduled = { cancelled: false, task };
    this.tasks.push(scheduled);
    return { cancel: () => (scheduled.cancelled = true) };
  }

  async runNext(): Promise<void> {
    const scheduled = this.tasks.find((candidate) => !candidate.cancelled);
    if (!scheduled) throw new Error("No active relationship retry is scheduled");
    scheduled.cancelled = true;
    scheduled.task();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  activeTaskCount(): number {
    return this.tasks.filter((candidate) => !candidate.cancelled).length;
  }
}

class MemorySocket implements WebSocketLike, HubSocketConnection {
  readonly readyState = 1;
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];

  send(_data: string | Uint8Array | ArrayBuffer, callback?: (error?: Error) => void): void {
    callback?.();
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
  }

  on(_event: "message" | "close" | "error", _listener: (...args: unknown[]) => void): void {}

  once(_event: "close" | "error", _listener: (...args: unknown[]) => void): void {}
}

interface MemorySocketAttempt {
  input: HubSocketCredentials;
  events: HubSocketEvents;
  socket: MemorySocket;
}

type EnrollmentOutcome = HubEnrollmentResult | Error | Promise<HubEnrollmentResult>;

class MemoryRelationshipRemote implements HubRelationshipRemote {
  readonly enrollments: HubEnrollment[] = [];
  readonly revocations: HubRevocation[] = [];
  readonly sockets: MemorySocketAttempt[] = [];

  constructor(private readonly outcomes: EnrollmentOutcome[] = []) {}

  async enroll(input: HubEnrollment): Promise<HubEnrollmentResult> {
    this.enrollments.push({ ...input, permissions: input.permissions.slice() });
    const outcome = this.outcomes.shift();
    if (outcome instanceof Error) throw outcome;
    if (outcome) return outcome;
    return {
      daemonId: input.daemonId,
      permissions: input.permissions.slice(),
      webSocketUrl: "wss://hub.test/daemon",
    };
  }

  async updatePermissions(input: HubPermissionUpdate): Promise<{ permissions: string[] }> {
    return { permissions: input.permissions.slice() };
  }

  async revoke(input: HubRevocation): Promise<void> {
    this.revocations.push({ ...input });
  }

  openSocket(input: HubSocketCredentials, events: HubSocketEvents): HubSocketConnection {
    const attempt = { input: { ...input }, events, socket: new MemorySocket() };
    this.sockets.push(attempt);
    return attempt.socket;
  }
}

interface TestController {
  controller: HubRelationshipController;
  clock: MemoryClock;
  remote: MemoryRelationshipRemote;
  attached: Array<{ daemonId: string; protocol: "legacy" | "session-v1" }>;
  invalidations: { count: number };
}

async function createController(remote: MemoryRelationshipRemote): Promise<TestController> {
  const paseoHome = await createTempDir("paseo-relationship-remote-");
  const clock = new MemoryClock();
  const attached: Array<{ daemonId: string; protocol: "legacy" | "session-v1" }> = [];
  const invalidations = { count: 0 };
  const executionAgents: HubExecutionAgents = {
    create: async () => {
      throw new Error("Unexpected Hub agent creation");
    },
    control: async () => undefined,
    subscribe: () => () => undefined,
    invalidateAuthority: async () => {
      invalidations.count += 1;
    },
  };
  const controller = new HubRelationshipController({
    paseoHome,
    hostname: "memory-host",
    serverId: "memory-server",
    daemonKeyFingerprint: `sha256:${"a".repeat(64)}`,
    logger: pino({ level: "silent" }),
    remote,
    clock,
    retryPolicy: clock,
    createDaemonId: () => "daemon-memory-1",
    attachSocket: async (_socket, options) => {
      attached.push({ daemonId: options.daemonId, protocol: options.sessionProtocol });
    },
    updateAttachedPermissions: () => undefined,
    createExecutionAgents: () => executionAgents,
  });
  return { controller, clock, remote, attached, invalidations };
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function connectInput() {
  return {
    hubUrl: "https://hub.test/",
    token: "one-time-token",
    permissions: ["hub.execute"],
    callerPermissions: () => OWNER_PERMISSIONS,
  };
}

describe("in-memory remote Hub relationship lifecycle", () => {
  it("correlates enrollment and socket responses, then releases authority on disconnect", async () => {
    const remote = new MemoryRelationshipRemote();
    const testController = await createController(remote);

    const connected = await testController.controller.connect(connectInput());
    expect(connected).toMatchObject({
      state: "connecting",
      daemonId: "daemon-memory-1",
      hubOrigin: "https://hub.test",
      permissions: ["hub.execute"],
      connectedAt: null,
      lastError: null,
    });
    expect(remote.enrollments).toHaveLength(1);
    expect(remote.sockets).toHaveLength(1);

    const socket = remote.sockets[0];
    socket.events.connected(socket.socket, "session-v1");
    await flush();
    expect(testController.controller.status()).toEqual({
      state: "connected",
      daemonId: "daemon-memory-1",
      hubOrigin: "https://hub.test",
      permissions: ["hub.execute"],
      connectedAt: "2026-07-13T00:00:00.000Z",
      lastError: null,
    });
    expect(testController.attached).toEqual([
      { daemonId: "daemon-memory-1", protocol: "session-v1" },
    ]);

    const disconnected = await testController.controller.disconnect({ force: false });
    expect(disconnected).toEqual({
      status: {
        state: "not_connected",
        daemonId: null,
        hubOrigin: null,
        permissions: [],
        connectedAt: null,
        lastError: null,
      },
    });
    expect(remote.revocations).toHaveLength(1);
    expect(remote.revocations[0]).toEqual({
      daemonId: "daemon-memory-1",
      hubOrigin: "https://hub.test",
      credential: socket.input.credential,
    });
    expect(socket.socket.closeCalls).toEqual([{}]);
  });

  it("ignores an enrollment response after a forced release", async () => {
    const enrollment = deferred<HubEnrollmentResult>();
    const remote = new MemoryRelationshipRemote([enrollment.promise]);
    const testController = await createController(remote);
    const connecting = testController.controller.connect(connectInput());

    await flush();
    expect(remote.enrollments).toHaveLength(1);
    const disconnected = await testController.controller.disconnect({ force: true });
    enrollment.resolve({
      daemonId: "daemon-memory-1",
      permissions: ["hub.execute"],
      webSocketUrl: "wss://hub.test/daemon",
    });

    expect(await connecting).toEqual(disconnected.status);
    expect(testController.controller.status()).toEqual(disconnected.status);
    expect(remote.sockets).toEqual([]);
    expect(testController.attached).toEqual([]);
    expect(testController.invalidations.count).toBe(0);
  });

  it("retries a failed enrollment through the in-memory scheduler and correlates the recovery", async () => {
    const remote = new MemoryRelationshipRemote([new Error("Hub is offline")]);
    const testController = await createController(remote);

    const firstResult = await testController.controller.connect(connectInput());
    expect(firstResult).toEqual({
      state: "reconnecting",
      daemonId: "daemon-memory-1",
      hubOrigin: "https://hub.test",
      permissions: ["hub.execute"],
      connectedAt: null,
      lastError: "Hub is offline",
    });
    expect(remote.enrollments).toHaveLength(1);
    expect(testController.clock.delays).toEqual([0]);
    expect(testController.clock.activeTaskCount()).toBe(1);

    await testController.clock.runNext();
    expect(remote.enrollments).toHaveLength(2);
    expect(remote.enrollments[1].idempotencyKey).toBe(remote.enrollments[0].idempotencyKey);
    expect(remote.sockets).toHaveLength(1);
    expect(testController.controller.status().state).toBe("connecting");

    remote.sockets[0].events.connected(remote.sockets[0].socket, "legacy");
    await flush();
    expect(testController.controller.status().state).toBe("connected");
    expect(testController.attached).toEqual([{ daemonId: "daemon-memory-1", protocol: "legacy" }]);
  });

  it("fences stale socket responses and closes the active socket during stop", async () => {
    const remote = new MemoryRelationshipRemote();
    const testController = await createController(remote);
    await testController.controller.connect(connectInput());
    const firstSocket = remote.sockets[0];
    firstSocket.events.connected(firstSocket.socket, "session-v1");
    await flush();

    firstSocket.events.closed(1006, "temporary failure");
    await testController.clock.runNext();
    expect(remote.sockets).toHaveLength(2);
    const secondSocket = remote.sockets[1];

    firstSocket.events.connected(firstSocket.socket, "legacy");
    expect(firstSocket.socket.closeCalls).toEqual([{}]);
    expect(testController.attached).toHaveLength(1);

    secondSocket.events.connected(secondSocket.socket, "session-v1");
    await flush();
    expect(testController.attached).toEqual([
      { daemonId: "daemon-memory-1", protocol: "session-v1" },
      { daemonId: "daemon-memory-1", protocol: "session-v1" },
    ]);

    await testController.controller.stop();
    expect(secondSocket.socket.closeCalls).toEqual([{}]);
    expect(testController.invalidations.count).toBe(1);
  });
});
