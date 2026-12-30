import { existsSync } from "node:fs";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { createTempDir } from "../../test-utils/temp-dir.js";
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
  HubRelationshipRemote,
  HubRevocation,
  HubPermissionUpdate,
  HubSocketConnection,
  HubSocketCredentials,
  HubSocketEvents,
} from "./relationship-remote.js";
import { HubEnrollmentRejectedError } from "./relationship-remote.js";
import { OWNER_PERMISSIONS } from "../authorization/index.js";
import type { WebSocketLike } from "../websocket-server.js";

class MemoryClock implements HubRelationshipClock, HubRelationshipRetryPolicy {
  readonly delays: number[] = [];
  private readonly tasks: Array<{ cancelled: boolean; task: () => void }> = [];
  private readonly current = new Date("2026-12-30T00:00:00.000Z");

  now(): Date {
    return this.current;
  }

  delay(attempt: number): number {
    this.delays.push(attempt);
    return attempt + 1;
  }

  schedule(_delayMs: number, task: () => void): ScheduledRelationshipTask {
    const entry = { cancelled: false, task };
    this.tasks.push(entry);
    return { cancel: () => (entry.cancelled = true) };
  }

  async runNext(): Promise<void> {
    const entry = this.tasks.find((candidate) => !candidate.cancelled);
    if (!entry) throw new Error("No active relationship task");
    entry.cancelled = true;
    entry.task();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  activeTaskCount(): number {
    return this.tasks.filter((entry) => !entry.cancelled).length;
  }
}

class MemorySocket implements WebSocketLike, HubSocketConnection {
  readyState = 1;
  readonly closeCalls: Array<{ code?: number; reason?: string }> = [];
  send(_data: string | Uint8Array | ArrayBuffer): void {}
  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    this.readyState = 3;
  }
  on(_event: "message" | "close" | "error", _listener: (...args: unknown[]) => void): void {}
  once(_event: "close" | "error", _listener: (...args: unknown[]) => void): void {}
}

interface SocketAttempt {
  input: HubSocketCredentials;
  events: HubSocketEvents;
  socket: MemorySocket;
}

type EnrollmentOutcome = HubEnrollmentResult | Error | Promise<HubEnrollmentResult>;

class MemoryRemote implements HubRelationshipRemote {
  readonly enrollments: HubEnrollment[] = [];
  readonly sockets: SocketAttempt[] = [];
  readonly revocations: HubRevocation[] = [];
  readonly outcomes: EnrollmentOutcome[] = [];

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

interface ControllerFixture {
  home: string;
  controller: HubRelationshipController;
  clock: MemoryClock;
  remote: MemoryRemote;
}

async function createFixture(): Promise<ControllerFixture> {
  const home = await createTempDir("paseo-hub-controller-wave229-");
  const clock = new MemoryClock();
  const remote = new MemoryRemote();
  const executionAgents: HubExecutionAgents = {
    create: async () => {
      throw new Error("Unexpected execution agent creation");
    },
    control: async () => undefined,
    subscribe: () => () => undefined,
    invalidateAuthority: async () => undefined,
  };
  const controller = new HubRelationshipController({
    paseoHome: home,
    hostname: "memory-host",
    serverId: "memory-server",
    daemonKeyFingerprint: `sha256:${"b".repeat(64)}`,
    logger: pino({ level: "silent" }),
    remote,
    clock,
    retryPolicy: clock,
    createDaemonId: () => "daemon-memory",
    attachSocket: async () => undefined,
    updateAttachedPermissions: () => undefined,
    createExecutionAgents: () => executionAgents,
  });
  return { home, controller, clock, remote };
}

function connectInput() {
  return {
    hubUrl: "https://hub.test/",
    token: "synthetic-token",
    permissions: ["hub.execute"],
    callerPermissions: () => OWNER_PERMISSIONS,
  };
}

const fixtures: ControllerFixture[] = [];

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.controller.stop()));
});

describe("HubRelationshipController Wave229 in-memory lifecycle", () => {
  it("recovers from a mismatched enrollment response without losing the ceremony", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    fixture.remote.outcomes.push({
      daemonId: "wrong-daemon",
      permissions: ["hub.execute"],
      webSocketUrl: "wss://hub.test/daemon",
    });

    const first = await fixture.controller.connect(connectInput());
    expect(first).toMatchObject({
      state: "reconnecting",
      lastError: "Hub enrollment response did not match the pending relationship",
    });
    expect(fixture.remote.enrollments).toHaveLength(1);
    expect(fixture.clock.activeTaskCount()).toBe(1);

    await fixture.clock.runNext();
    expect(fixture.remote.enrollments).toHaveLength(2);
    expect(fixture.remote.enrollments[1]?.idempotencyKey).toBe(
      fixture.remote.enrollments[0]?.idempotencyKey,
    );
    expect(fixture.remote.sockets).toHaveLength(1);
    expect(fixture.controller.status().state).toBe("connecting");
  });

  it("discards rejected pending authority and leaves no relationship file", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    fixture.remote.outcomes.push(new HubEnrollmentRejectedError(403));

    const result = await fixture.controller
      .connect(connectInput())
      .catch((error: unknown) => error);

    expect(result).toBeInstanceOf(HubEnrollmentRejectedError);
    expect(fixture.controller.status()).toEqual({
      state: "not_connected",
      daemonId: null,
      hubOrigin: null,
      permissions: [],
      connectedAt: null,
      lastError: null,
    });
    expect(fixture.remote.sockets).toEqual([]);
    expect(existsSync(path.join(fixture.home, "hub-relationship.json"))).toBe(false);
  });

  it("redials after a failed socket, fences the stale generation, and revokes on authentication rejection", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    await fixture.controller.connect(connectInput());
    const first = fixture.remote.sockets[0];
    if (!first) throw new Error("Expected first socket");
    first.events.connected(first.socket, "session-v1");
    expect(fixture.controller.status().state).toBe("connected");

    first.events.failed(new Error("memory transport failed"));
    expect(fixture.controller.status()).toMatchObject({
      state: "reconnecting",
      lastError: "memory transport failed",
    });
    await fixture.clock.runNext();
    const second = fixture.remote.sockets[1];
    if (!second) throw new Error("Expected redial socket");

    first.events.connected(first.socket, "legacy");
    expect(first.socket.closeCalls).toEqual([{}]);
    second.events.connected(second.socket, "session-v1");
    expect(fixture.controller.status().state).toBe("connected");

    second.events.rejected(401);
    expect(fixture.controller.status()).toMatchObject({
      state: "revoked",
      lastError: "Hub rejected socket authentication (401)",
    });
    expect(fixture.clock.activeTaskCount()).toBe(0);
  });

  it("waits for an in-flight enrollment before revoking and removes local authority", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    let resolveEnrollment: (result: HubEnrollmentResult) => void = () => undefined;
    fixture.remote.outcomes.push(
      new Promise<HubEnrollmentResult>((resolve) => {
        resolveEnrollment = resolve;
      }),
    );
    const connecting = fixture.controller.connect(connectInput());
    await new Promise<void>((resolve) => setImmediate(resolve));

    const disconnecting = fixture.controller.disconnect({ force: false });
    expect(fixture.remote.revocations).toEqual([]);
    resolveEnrollment({
      daemonId: "daemon-memory",
      permissions: ["hub.execute"],
      webSocketUrl: "wss://hub.test/daemon",
    });

    await expect(connecting).resolves.toMatchObject({ state: "disconnecting" });
    await expect(disconnecting).resolves.toMatchObject({ status: { state: "not_connected" } });
    expect(fixture.remote.revocations).toHaveLength(1);
    expect(fixture.controller.status().state).toBe("not_connected");
  });

  it("removes local authority with a warning when remote revocation fails", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    await fixture.controller.connect(connectInput());
    fixture.remote.revoke = async (input: HubRevocation): Promise<void> => {
      fixture.remote.revocations.push({ ...input });
      throw new Error("Hub unavailable");
    };

    const result = await fixture.controller.disconnect({ force: false });

    expect(result.status.state).toBe("not_connected");
    expect(result.warning).toBe(
      "Hub could not be reached; local relationship removed, but server-side revocation may remain pending.",
    );
    expect(fixture.remote.revocations).toHaveLength(1);
  });
});
