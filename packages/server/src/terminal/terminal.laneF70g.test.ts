import { describe, expect, it, vi } from "vitest";
import pino from "pino";
import { EventEmitter } from "node:events";
import { SessionDelivery } from "../server/session/owned-subscriptions/index.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../server/messages.js";
import type { TerminalCell, TerminalState } from "@getpaseo/protocol/messages";
import type { TerminalActivity } from "@getpaseo/protocol/terminal-activity";

import { applyTerminalSize } from "./terminal-size-ownership.js";
import {
  encodeTerminalRestoreFrame,
  resolveRestoreAfterOutputOverflow,
  resolveTerminalRestoreSnapshotOptions,
} from "./terminal-restore.js";
import { TerminalOutputCoalescer } from "./terminal-output-coalescer.js";
import {
  assertTerminalCommandCanStart,
  buildTerminalEnvironment,
  TerminalCommandNotFoundError,
  type ClientMessage,
  type ServerMessage,
  type TerminalExitInfo,
  type TerminalSession,
} from "./terminal.js";
import { TerminalSessionController } from "./terminal-session-controller.js";
import { createWorkerTerminalManager } from "./worker-terminal-manager.js";
import type { TerminalWorkerConnection } from "./terminal-worker-client.js";
import type {
  TerminalWorkerRequest,
  TerminalWorkerToParentMessage,
} from "./terminal-worker-protocol.js";

interface TerminalSizeRequest {
  rows: number;
  cols: number;
  intent?: "claim" | "update";
}

function state(text: string): TerminalState {
  const grid: TerminalCell[] = Array.from({ length: 12 }, (_, index) => ({
    char: text[index] ?? " ",
  }));
  return {
    rows: 1,
    cols: 12,
    grid: [grid],
    scrollback: [],
    cursor: { row: 0, col: text.length },
  };
}

class Worker extends EventEmitter implements TerminalWorkerConnection {
  connected = true;
  killed = false;
  readonly workerPid = 702;
  readonly protocolVersion = 5;
  readonly messages: TerminalWorkerRequest[] = [];

  send(message: TerminalWorkerRequest, callback: (error: Error | null) => void): boolean {
    this.messages.push(message);
    callback(null);
    return true;
  }

  disconnect(): void {
    this.connected = false;
    this.emit("close");
  }

  kill(): boolean {
    this.killed = true;
    this.connected = false;
    this.emit("close");
    return true;
  }

  message(message: TerminalWorkerToParentMessage): void {
    this.emit("message", message);
  }
}

function createSession(): {
  session: TerminalSession;
  sent: ClientMessage[];
  emit: (message: ServerMessage) => void;
} {
  const messageListeners = new Set<(message: ServerMessage) => void>();
  const exitListeners = new Set<(info: TerminalExitInfo) => void>();
  const sent: ClientMessage[] = [];
  let exitInfo: TerminalExitInfo | null = null;
  let title: string | undefined = undefined;
  let activity: TerminalActivity | null = null;
  const session: TerminalSession = {
    id: "terminal-1",
    name: "Shell",
    cwd: "/workspace",
    workspaceId: "workspace-1",
    send: (message) => sent.push(message),
    subscribe: (listener) => {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
    onExit: (listener) => {
      const currentExit = exitInfo;
      if (currentExit) queueMicrotask(() => listener(currentExit));
      else exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
    onCommandFinished: () => () => {},
    onTitleChange: () => () => {},
    onActivityChange: () => () => {},
    getSize: () => ({ rows: 24, cols: 80 }),
    hasOutput: () => true,
    getReplayPreamble: () => "",
    getTitle: () => title,
    getActivity: () => activity,
    setActivity: (next) => {
      activity = { state: next, changedAt: 1 };
    },
    clearActivityAttention: () => false,
    getExitInfo: () => exitInfo,
    kill: () => {},
    killAndWait: async () => {},
  };
  return {
    session,
    sent,
    emit: (message) => {
      for (const listener of messageListeners) listener(message);
    },
  };
}

describe("terminal lane F70g", () => {
  it("keeps restore policy and binary frame contracts exact", () => {
    expect(
      resolveTerminalRestoreSnapshotOptions({
        restore: { mode: "visible-snapshot", scrollbackLines: 0 },
        chunked: false,
      }),
    ).toEqual({ scrollbackLines: 0 });
    expect(
      resolveTerminalRestoreSnapshotOptions({
        restore: { mode: "full-snapshot" },
        chunked: false,
      }),
    ).toBeUndefined();
    expect(resolveRestoreAfterOutputOverflow({ mode: "live" })).toEqual({
      mode: "visible-snapshot",
      scrollbackLines: 500,
    });
    expect(
      resolveRestoreAfterOutputOverflow({ mode: "visible-snapshot", scrollbackLines: 14 }),
    ).toEqual({ mode: "visible-snapshot", scrollbackLines: 14 });

    const snapshot = state("snapshot");
    const restore = encodeTerminalRestoreFrame({
      slot: 4,
      data: new TextEncoder().encode(JSON.stringify({ state: snapshot, revision: 7 })),
    });
    expect(restore).toBeInstanceOf(Uint8Array);
    expect(restore.byteLength).toBeGreaterThan(100);
  });

  it("coalesces leading and trailing output and disposes pending timers", () => {
    vi.useFakeTimers();
    try {
      const flushes: string[] = [];
      const coalescer = new TerminalOutputCoalescer({
        timers: { setTimeout, clearTimeout },
        flushDelayMs: 5,
        onFlush: ({ payload }) => flushes.push(payload.toString("utf8")),
      });
      coalescer.handle("first");
      expect(flushes).toEqual(["first"]);
      vi.advanceTimersByTime(1);
      coalescer.handle("second");
      expect(flushes).toEqual(["first"]);
      vi.advanceTimersByTime(5);
      expect(flushes).toEqual(["first", "second"]);
      coalescer.handle("discard");
      coalescer.dispose();
      vi.runOnlyPendingTimers();
      expect(flushes).toEqual(["first", "second"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies source-owned terminal sizes and rejects stale updates", () => {
    const fake = createSession();
    const claim: TerminalSizeRequest = { rows: 40, cols: 120, intent: "claim" };
    const update: TerminalSizeRequest = { rows: 41, cols: 121, intent: "update" };
    const stale: TerminalSizeRequest = { rows: 42, cols: 122, intent: "update" };
    const sourceA = {};
    const sourceB = {};
    expect(applyTerminalSize(fake.session, sourceA, claim)).toBe(true);
    expect(fake.sent).toEqual([{ type: "resize", rows: 40, cols: 120 }]);
    expect(applyTerminalSize(fake.session, sourceB, update)).toBe(false);
    expect(applyTerminalSize(fake.session, sourceA, update)).toBe(true);
    expect(applyTerminalSize(fake.session, sourceB, stale)).toBe(false);
    expect(fake.sent).toEqual([
      { type: "resize", rows: 40, cols: 120 },
      { type: "resize", rows: 41, cols: 121 },
    ]);
  });

  it("handles worker lifecycle events, state refresh, activity, title, and cleanup in memory", async () => {
    const worker = new Worker();
    const manager = createWorkerTerminalManager({
      worker,
      requestTimeoutMs: 100,
    });
    const creating = manager.createTerminal({
      id: "terminal-1",
      cwd: "/workspace",
      workspaceId: "workspace-1",
    });
    const request = worker.messages.find((message) => message.type === "createTerminal");
    if (!request || request.type !== "createTerminal") throw new Error("create request missing");
    const terminal = {
      id: "terminal-1",
      name: "Shell",
      cwd: "/workspace",
      workspaceId: "workspace-1",
      activity: null,
    };
    worker.message({
      type: "terminalCreated",
      terminal,
      state: { ...state("initial"), hasOutput: true },
    });
    worker.message({
      type: "response",
      requestId: request.requestId,
      ok: true,
      result: { terminal, state: { ...state("initial"), hasOutput: true } },
    });
    const session = await creating;
    const activities: Array<{ state: string | null; previous: string | null }> = [];
    const contributions: string[] = [];
    manager.subscribeTerminalActivity((event) =>
      activities.push({
        state: event.activity?.state ?? null,
        previous: event.previous?.state ?? null,
      }),
    );
    manager.subscribeTerminalWorkspaceContributionChanged((event) =>
      contributions.push(event.terminalId),
    );

    worker.message({
      type: "terminalMessage",
      terminalId: session.id,
      message: { type: "output", data: "updated", revision: 2 },
      replayPreamble: "pre",
    });
    worker.message({
      type: "terminalActivityChange",
      terminalId: session.id,
      activity: { state: "working", changedAt: 1 },
      previous: null,
    });
    worker.message({
      type: "terminalActivityChange",
      terminalId: session.id,
      activity: { state: "idle", changedAt: 2 },
      previous: { state: "working", changedAt: 1 },
    });
    worker.message({ type: "terminalTitleChange", terminalId: session.id, title: "Renamed" });
    expect(session.getTitle()).toBe("Renamed");
    expect(activities).toEqual([
      { state: "working", previous: null },
      { state: "idle", previous: "working" },
    ]);
    expect(contributions).toEqual([session.id, session.id]);

    const exitInfo: TerminalExitInfo = { exitCode: 0, signal: null, lastOutputLines: [] };
    worker.message({ type: "terminalExit", terminalId: session.id, info: exitInfo });
    expect(session.getExitInfo()).toEqual(exitInfo);
    expect(manager.getTerminal(session.id)).toBeUndefined();
    expect(await manager.getTerminals("/workspace")).toEqual([]);
    manager.killAll();
  });

  it("returns explicit command and controller failures without spawning anything", async () => {
    const environment = buildTerminalEnvironment({
      shell: "/bin/bash",
      env: { PATH: "/usr/bin" },
      paseoCliBinDir: null,
      paseoHookCliPath: null,
    });
    expect(environment).toMatchObject({
      TERM: "xterm-256color",
      TERM_PROGRAM: "kitty",
      PATH: "/usr/bin",
    });
    await expect(
      assertTerminalCommandCanStart({
        command: "missing-f70g",
        cwd: "/workspace",
        env: { PATH: "/empty" },
        platform: "linux",
      }),
    ).rejects.toBeInstanceOf(TerminalCommandNotFoundError);

    const outbound: SessionOutboundMessage[] = [];
    const delivery = new SessionDelivery((_source, message) => {
      outbound.push(message);
    });
    const source = {};
    delivery.attach(source, true);
    const controller = new TerminalSessionController({
      terminalManager: null,
      emit: (message) => {
        outbound.push(message);
      },
      hasBinaryChannel: () => false,
      isPathWithinRoot: () => false,
      sessionLogger: pino({ enabled: false }),
    });
    const request: SessionInboundMessage = {
      type: "create_terminal_request",
      cwd: "/workspace",
      requestId: "create-1",
    };
    await delivery.request(source, request, async () => {
      await controller.dispatch(request, delivery);
    });
    expect(outbound).toContainEqual({
      type: "create_terminal_response",
      payload: { terminal: null, error: "Terminal manager not available", requestId: "create-1" },
    });
    await delivery.close();
  });
});
