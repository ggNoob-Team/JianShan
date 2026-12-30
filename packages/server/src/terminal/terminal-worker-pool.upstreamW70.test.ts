import { describe, expect, it } from "vitest";

import type { TerminalActivityState } from "@getpaseo/protocol/terminal-activity";
import type { CaptureTerminalLinesResult } from "./terminal-capture.js";
import {
  createTerminalWorkerPool,
  NoTerminalWorkerAvailableError,
  TerminalWorkerIncompatibleError,
  type TerminalWorkerPoolMember,
} from "./terminal-worker-pool.js";
import type { TerminalSession } from "./terminal.js";
import type { TerminalsChangedEvent } from "./terminal-manager.js";
import type { DaemonTerminalManager } from "./worker-terminal-manager.js";

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

interface FakeManagerState {
  directories: string[];
  envRegistrations: Array<{ cwd: string; env: Record<string, string> }>;
  detachCalls: Array<{ afterPendingRequests?: boolean } | undefined>;
  changed: Array<(event: TerminalsChangedEvent) => void>;
}

function createSession(id: string, cwd: string): TerminalSession {
  return {
    id,
    name: id,
    cwd,
    workspaceId: "workspace-1",
    send: () => {},
    subscribe: () => () => {},
    onExit: () => () => {},
    onCommandFinished: () => () => {},
    onTitleChange: () => () => {},
    onActivityChange: () => () => {},
    getSize: () => ({ rows: 24, cols: 80 }),
    hasOutput: () => false,
    getReplayPreamble: () => "",
    getTitle: () => undefined,
    getActivity: () => null,
    setActivity: (_state: TerminalActivityState) => {},
    clearActivityAttention: () => false,
    getExitInfo: () => null,
    kill: () => {},
    killAndWait: async () => {},
  };
}

function createManager(state: FakeManagerState): DaemonTerminalManager {
  const sessions = new Map<string, TerminalSession>();
  return {
    getTerminals: async (cwd) => [...sessions.values()].filter((session) => session.cwd === cwd),
    createTerminal: async (options) => {
      const session = createSession(options.id ?? `terminal-${sessions.size + 1}`, options.cwd);
      sessions.set(session.id, session);
      if (!state.directories.includes(options.cwd)) state.directories.push(options.cwd);
      return session;
    },
    registerCwdEnv: (registration) => state.envRegistrations.push(registration),
    validateTerminalActivityToken: () => "unknown",
    getTerminal: (id) => sessions.get(id),
    replayTerminal: async () => null,
    setTerminalTitle: async (id) => sessions.has(id),
    setTerminalActivity: async (id) => sessions.has(id),
    clearTerminalAttention: async (id) => sessions.has(id),
    killTerminal: (id) => sessions.delete(id),
    killTerminalAndWait: async (id) => {
      sessions.delete(id);
    },
    captureTerminal: async (): Promise<CaptureTerminalLinesResult> => ({
      lines: [],
      totalLines: 0,
    }),
    listDirectories: () => [...state.directories],
    killAll: () => sessions.clear(),
    subscribeTerminalsChanged: (listener) => {
      state.changed.push(listener);
      return () => {
        const index = state.changed.indexOf(listener);
        if (index >= 0) state.changed.splice(index, 1);
      };
    },
    subscribeTerminalActivity: () => () => {},
    subscribeTerminalWorkspaceContributionChanged: () => () => {},
    adoptTerminals: async () => sessions.size,
    closeTerminals: async () => sessions.clear(),
    detach: async (options) => {
      state.detachCalls.push(options);
    },
  };
}

function createMember(state: FakeManagerState, workerPid: number): TerminalWorkerPoolMember {
  return {
    manager: createManager(state),
    workerPid,
    exited: new Promise<void>(() => {}),
    ready: async () => true,
    stopRecovery: () => {},
  };
}

const createOptions = {
  id: "terminal-1",
  cwd: "/workspace",
  workspaceId: "workspace-1",
};

describe("createTerminalWorkerPool upstream lifecycle", () => {
  it("coalesces concurrent starts and replays every cwd environment registration", async () => {
    const started = deferred<TerminalWorkerPoolMember>();
    const state: FakeManagerState = {
      directories: [],
      envRegistrations: [],
      detachCalls: [],
      changed: [],
    };
    let startCalls = 0;
    const member = createMember(state, 801);
    const pool = createTerminalWorkerPool({
      current: null,
      draining: [],
      incompatible: null,
      startCurrent: async () => {
        startCalls += 1;
        return started.promise;
      },
      closeAll: async () => {},
    });
    pool.registerCwdEnv({ cwd: "/workspace", env: { PASEO_TEST: "yes" } });

    const first = pool.createTerminal(createOptions);
    const second = pool.createTerminal({ ...createOptions, id: "terminal-2" });
    expect(startCalls).toBe(1);
    started.resolve(member);
    const [firstSession, secondSession] = await Promise.all([first, second]);

    expect(firstSession.id).toBe("terminal-1");
    expect(secondSession.id).toBe("terminal-2");
    expect(state.envRegistrations).toEqual([{ cwd: "/workspace", env: { PASEO_TEST: "yes" } }]);
  });

  it("allows a failed worker launch to be retried by the next terminal creation", async () => {
    const firstFailure = deferred<TerminalWorkerPoolMember>();
    const state: FakeManagerState = {
      directories: [],
      envRegistrations: [],
      detachCalls: [],
      changed: [],
    };
    const member = createMember(state, 802);
    let starts = 0;
    const pool = createTerminalWorkerPool({
      current: null,
      draining: [],
      incompatible: null,
      startCurrent: async () => {
        starts += 1;
        if (starts === 1) return firstFailure.promise;
        return member;
      },
      closeAll: async () => {},
    });

    const failed = pool.createTerminal(createOptions);
    firstFailure.reject(new Error("worker launch failed"));
    await expect(failed).rejects.toThrow("worker launch failed");
    const recovered = await pool.createTerminal({ ...createOptions, id: "recovered" });
    expect(recovered.id).toBe("recovered");
    expect(starts).toBe(2);
  });

  it("drains the old worker after its final terminal exits and rejects incompatible homes", async () => {
    const state: FakeManagerState = {
      directories: ["/draining"],
      envRegistrations: [],
      detachCalls: [],
      changed: [],
    };
    const draining = createMember(state, 803);
    let drained = 0;
    const pool = createTerminalWorkerPool({
      current: null,
      draining: [draining],
      incompatible: null,
      onDrained: () => {
        drained += 1;
      },
      closeAll: async () => {},
    });
    state.directories.length = 0;
    for (const listener of state.changed) listener({ cwd: "/draining", terminals: [] });
    await Promise.resolve();
    expect(state.detachCalls).toEqual([{ afterPendingRequests: true }]);
    expect(drained).toBe(1);

    const incompatible = new TerminalWorkerIncompatibleError({
      paseoVersion: "9.9.9",
      protocolVersion: 99,
    });
    const blocked = createTerminalWorkerPool({
      current: null,
      draining: [],
      incompatible,
      closeAll: async () => {},
    });
    await expect(blocked.createTerminal(createOptions)).rejects.toBe(incompatible);
    await expect(blocked.getTerminals("/workspace")).rejects.toBe(incompatible);
    expect(blocked.getUnavailableError?.()).toBe(incompatible);

    await pool.detach();
    await expect(pool.createTerminal(createOptions)).rejects.toBeInstanceOf(
      NoTerminalWorkerAvailableError,
    );
  });
});
