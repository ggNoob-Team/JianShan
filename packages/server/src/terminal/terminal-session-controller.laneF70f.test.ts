import { describe, expect, it } from "vitest";
import pino from "pino";
import { SessionDelivery } from "../server/session/owned-subscriptions/index.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../server/messages.js";
import type { TerminalCell, TerminalState } from "@getpaseo/protocol/messages";
import type { TerminalActivity } from "@getpaseo/protocol/terminal-activity";
import {
  buildTerminalEnvironment,
  assertTerminalCommandCanStart,
  TerminalCommandNotFoundError,
  resolveTerminalSpawnCommand,
  type ClientMessage,
  type ServerMessage,
  type TerminalSession,
} from "./terminal.js";
import { TerminalSessionController } from "./terminal-session-controller.js";
import type { TerminalManager } from "./terminal-manager.js";
import { createWorkerTerminalManager } from "./worker-terminal-manager.js";
import type {
  TerminalWorkerRequest,
  TerminalWorkerToParentMessage,
} from "./terminal-worker-protocol.js";
import type { TerminalWorkerConnection } from "./terminal-worker-client.js";
import type { TerminalExitInfo } from "./terminal.js";
import type { CaptureTerminalLinesResult } from "./terminal-capture.js";
import type { TerminalListItem } from "./terminal-manager.js";
import type { TerminalWorkspaceContributionChangedListener } from "./terminal-manager.js";
import type { TerminalActivityListener, TerminalsChangedListener } from "./terminal-manager.js";
import { EventEmitter } from "node:events";

function terminalState(text: string): TerminalState {
  const row: TerminalCell[] = Array.from({ length: 20 }, (_, index) => ({
    char: text[index] ?? " ",
  }));
  return {
    rows: 1,
    cols: 20,
    grid: [row],
    scrollback: [],
    cursor: { row: 0, col: text.length },
  };
}

class InMemoryTerminalWorker extends EventEmitter implements TerminalWorkerConnection {
  connected = true;
  killed = false;
  readonly workerPid = 701;
  readonly protocolVersion = 5;
  readonly sentMessages: TerminalWorkerRequest[] = [];

  send(message: TerminalWorkerRequest, callback: (error: Error | null) => void): boolean {
    this.sentMessages.push(message);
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

  emitWorkerMessage(message: TerminalWorkerToParentMessage): void {
    this.emit("message", message);
  }
}

function createWorkerTerminal(worker: InMemoryTerminalWorker) {
  const manager = createWorkerTerminalManager({ worker, requestTimeoutMs: 100 });
  const creating = manager.createTerminal({
    id: "terminal-1",
    cwd: "/workspace",
    workspaceId: "ws-1",
  });
  const request = worker.sentMessages.find((message) => message.type === "createTerminal");
  if (!request || request.type !== "createTerminal") {
    throw new Error("createTerminal request was not sent");
  }
  const terminal = {
    id: "terminal-1",
    name: "Shell",
    cwd: "/workspace",
    workspaceId: "ws-1",
    activity: null,
  };
  const state = { ...terminalState("ready"), hasOutput: true };
  worker.emitWorkerMessage({ type: "terminalCreated", terminal, state });
  worker.emitWorkerMessage({
    type: "response",
    requestId: request.requestId,
    ok: true,
    result: { terminal, state },
  });
  return { manager, creating, worker };
}

function createFakeSession(): {
  session: TerminalSession;
  emitMessage: (message: ServerMessage) => void;
  exit: (info: TerminalExitInfo) => void;
  sent: ClientMessage[];
} {
  const messageListeners = new Set<(message: ServerMessage) => void>();
  const exitListeners = new Set<(info: TerminalExitInfo) => void>();
  const sent: ClientMessage[] = [];
  let title: string | undefined = undefined;
  let activity: TerminalActivity | null = null;
  let exitInfo: TerminalExitInfo | null = null;
  const session: TerminalSession = {
    id: "terminal-1",
    name: "Shell",
    cwd: "/workspace",
    workspaceId: "ws-1",
    send: (message) => sent.push(message),
    subscribe: (listener) => {
      messageListeners.add(listener);
      queueMicrotask(() => listener({ type: "snapshotReady", revision: 1 }));
      return () => messageListeners.delete(listener);
    },
    onExit: (listener) => {
      const currentExitInfo = exitInfo;
      if (currentExitInfo) queueMicrotask(() => listener(currentExitInfo));
      else exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
    onCommandFinished: () => () => {},
    onTitleChange: () => () => {},
    onActivityChange: () => () => {},
    getSize: () => ({ rows: 24, cols: 80 }),
    hasOutput: () => true,
    getReplayPreamble: () => "\x1b[?1h\x1b[?2004h",
    getTitle: () => title,
    getActivity: () => activity,
    setActivity: (state) => {
      activity = { state, changedAt: 1 };
    },
    clearActivityAttention: () => false,
    getExitInfo: () => exitInfo,
    kill: () => {},
    killAndWait: async () => {},
  };
  return {
    session,
    sent,
    emitMessage: (message) => {
      for (const listener of messageListeners) listener(message);
    },
    exit: (info) => {
      exitInfo = info;
      for (const listener of exitListeners) listener(info);
    },
  };
}

function createFakeManager(session: TerminalSession): TerminalManager {
  const terminalsChangedListeners = new Set<TerminalsChangedListener>();
  const activityListeners = new Set<TerminalActivityListener>();
  const contributionListeners = new Set<TerminalWorkspaceContributionChangedListener>();
  const emptyCapture: CaptureTerminalLinesResult = { lines: [], totalLines: 0 };
  const item: TerminalListItem = {
    id: session.id,
    name: session.name,
    cwd: session.cwd,
    workspaceId: session.workspaceId,
    activity: session.getActivity(),
  };
  const noOp = (): void => {};
  const noOpAsync = async (): Promise<void> => {};
  const manager: TerminalManager = {
    getTerminals: async () => [session],
    createTerminal: async () => session,
    registerCwdEnv: noOp,
    validateTerminalActivityToken: () => "unknown",
    getTerminal: (id) => (id === session.id ? session : undefined),
    setTerminalTitle: async (id) => id === session.id,
    setTerminalActivity: async () => true,
    clearTerminalAttention: async () => false,
    killTerminal: noOp,
    killTerminalAndWait: noOpAsync,
    captureTerminal: async () => emptyCapture,
    replayTerminal: async () => null,
    listDirectories: () => [session.cwd],
    killAll: noOp,
    subscribeTerminalsChanged: (listener) => {
      terminalsChangedListeners.add(listener);
      return () => terminalsChangedListeners.delete(listener);
    },
    subscribeTerminalActivity: (listener) => {
      activityListeners.add(listener);
      return () => activityListeners.delete(listener);
    },
    subscribeTerminalWorkspaceContributionChanged: (listener) => {
      contributionListeners.add(listener);
      return () => contributionListeners.delete(listener);
    },
  };
  void item;
  void terminalsChangedListeners;
  void activityListeners;
  void contributionListeners;
  return manager;
}

describe("terminal lane F70f", () => {
  it("keeps two worker subscribers in sync, forwards resize, and removes exited records", async () => {
    const worker = new InMemoryTerminalWorker();
    const { manager, creating } = createWorkerTerminal(worker);
    const session = await creating;
    const first: ServerMessage[] = [];
    const second: ServerMessage[] = [];
    const unsubscribeFirst = session.subscribe((message) => first.push(message));
    const unsubscribeSecond = session.subscribe((message) => second.push(message));

    worker.emitWorkerMessage({
      type: "terminalMessage",
      terminalId: session.id,
      message: { type: "output", data: "hello\n", revision: 2 },
      replayPreamble: "preamble",
    });
    expect(first).toEqual([{ type: "output", data: "hello\n", revision: 2 }]);
    expect(second).toEqual([{ type: "output", data: "hello\n", revision: 2 }]);

    session.send({ type: "resize", rows: 40, cols: 120 });
    expect(worker.sentMessages.at(-1)).toEqual({
      type: "send",
      requestId: expect.any(String),
      terminalId: session.id,
      message: { type: "resize", rows: 40, cols: 120 },
    });
    expect(session.getSize()).toEqual({ rows: 40, cols: 120 });

    const exitInfo: TerminalExitInfo = { exitCode: 0, signal: null, lastOutputLines: ["hello"] };
    worker.emitWorkerMessage({ type: "terminalExit", terminalId: session.id, info: exitInfo });
    expect(session.getExitInfo()).toEqual(exitInfo);
    expect(manager.getTerminal(session.id)).toBeUndefined();
    expect(await manager.getTerminals("/workspace")).toEqual([]);
    unsubscribeFirst();
    unsubscribeSecond();
    manager.killAll();
  });

  it("rejects failed creation and pending requests when the in-memory worker fails", async () => {
    const worker = new InMemoryTerminalWorker();
    const manager = createWorkerTerminalManager({
      worker,
      requestTimeoutMs: 100,
    });
    const creating = manager.createTerminal({
      id: "failed",
      cwd: "/workspace",
      workspaceId: "ws-1",
    });
    const request = worker.sentMessages.find((message) => message.type === "createTerminal");
    if (!request || request.type !== "createTerminal") throw new Error("missing create request");
    worker.emitWorkerMessage({
      type: "response",
      requestId: request.requestId,
      ok: false,
      error: "spawn rejected",
    });
    await expect(creating).rejects.toThrow("spawn rejected");
    expect(manager.getTerminal("failed")).toBeUndefined();

    worker.emit("close");
    expect(manager.getTerminal("failed")).toBeUndefined();
  });

  it("restores a stream before replaying output and forwards controller input", async () => {
    const fake = createFakeSession();
    const manager = createFakeManager(fake.session);
    const outbound: SessionOutboundMessage[] = [];
    const delivery = new SessionDelivery(
      (_source, message) => {
        outbound.push(message);
      },
      () => {},
    );
    const source = {};
    delivery.attach(source, true);
    const controller = new TerminalSessionController({
      terminalManager: manager,
      emit: (message) => {
        outbound.push(message);
      },
      hasBinaryChannel: () => true,
      isPathWithinRoot: (root, candidate) => root === candidate || candidate.startsWith(`${root}/`),
      sessionLogger: pino({ enabled: false }),
    });

    const subscribe: SessionInboundMessage = {
      type: "subscribe_terminal_request",
      terminalId: fake.session.id,
      requestId: "sub-1",
      restore: { mode: "visible-snapshot", scrollbackLines: 20 },
    };
    await delivery.request(source, subscribe, async () => {
      await controller.dispatch(subscribe, delivery);
    });
    await new Promise((resolve) => setImmediate(resolve));
    fake.emitMessage({ type: "output", data: "after-restore\n", revision: 2 });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(outbound).toContainEqual({
      type: "subscribe_terminal_response",
      payload: expect.objectContaining({
        terminalId: fake.session.id,
        error: null,
        requestId: "sub-1",
      }),
    });
    await delivery.request(
      source,
      {
        type: "terminal_input",
        terminalId: fake.session.id,
        message: { type: "input", data: "x" },
      },
      async () => {
        await controller.dispatch(
          {
            type: "terminal_input",
            terminalId: fake.session.id,
            message: { type: "input", data: "x" },
          },
          delivery,
        );
      },
    );
    expect(fake.sent).toEqual([{ type: "input", data: "x" }]);
    await delivery.close();
  });

  it("keeps terminal environment and command-start guards deterministic without spawning a process", async () => {
    const environment = buildTerminalEnvironment({
      shell: "/bin/bash",
      env: { PATH: "/usr/bin", CUSTOM: "value" },
      paseoCliBinDir: "/paseo/bin",
      paseoHookCliPath: "/paseo/hook",
    });
    expect(environment).toMatchObject({
      TERM: "xterm-256color",
      TERM_PROGRAM: "kitty",
      CUSTOM: "value",
      PASEO_HOOK_CLI: "/paseo/hook",
    });
    expect(environment.PATH?.split(":").slice(0, 2)).toEqual(["/paseo/bin", "/usr/bin"]);

    await expect(
      assertTerminalCommandCanStart({
        command: "missing-terminal-laneF70f",
        cwd: "/workspace",
        env: { PATH: "/no/bin" },
        platform: "linux",
      }),
    ).rejects.toBeInstanceOf(TerminalCommandNotFoundError);
    await expect(
      assertTerminalCommandCanStart({
        command: undefined,
        cwd: "/workspace",
        env: {},
        platform: "linux",
      }),
    ).resolves.toBeUndefined();
    await expect(
      assertTerminalCommandCanStart({
        command: "missing-terminal-laneF70f",
        cwd: "/workspace",
        env: {},
        platform: "win32",
      }),
    ).resolves.toBeUndefined();
    await expect(
      resolveTerminalSpawnCommand("codex", ["--model", "x"], {
        platform: "linux",
        resolveExecutable: async () => "/usr/bin/codex",
      }),
    ).resolves.toEqual({ command: "codex", args: ["--model", "x"] });
  });
});
