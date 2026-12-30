import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalTerminalManager } from "../../terminal/terminal-manager.js";
import type { LocalTerminalSession, TerminalExitInfo } from "../../terminal/terminal.js";
import { createStub } from "../test-utils/class-mocks.js";

const boundary = vi.hoisted(() => ({
  mkdtemp: vi.fn(),
  rmdir: vi.fn(),
}));
vi.mock("node:fs/promises", () => ({ mkdtemp: boundary.mkdtemp, rmdir: boundary.rmdir }));
vi.mock("node:os", () => ({ tmpdir: () => "/memory-tmp" }));

const { createLocalJobService } = await import("./local-job-service.js");

class MemorySession extends EventEmitter implements LocalTerminalSession {
  readonly id: string;
  readonly pid = 900;
  readonly name = "memory-job";
  readonly cwd = "/memory";
  readonly workspaceId = "memory-workspace";
  private exitInfo: TerminalExitInfo | null = null;
  private output: string[] = [];

  constructor(id: string) {
    super();
    this.id = id;
  }
  send(): void {}
  subscribe(): () => void {
    return () => undefined;
  }
  onExit(listener: (info: TerminalExitInfo) => void): () => void {
    this.on("exit", listener);
    return () => this.off("exit", listener);
  }
  onCommandFinished(): () => void {
    return () => undefined;
  }
  onTitleChange(): () => void {
    return () => undefined;
  }
  onActivityChange(): () => void {
    return () => undefined;
  }
  getSize(): { rows: number; cols: number } {
    return { rows: 24, cols: 80 };
  }
  hasOutput(): boolean {
    return this.output.length > 0;
  }
  getReplayPreamble(): string {
    return "";
  }
  getTitle(): string | undefined {
    return this.name;
  }
  getActivity(): null {
    return null;
  }
  setActivity(): void {}
  clearActivityAttention(): boolean {
    return false;
  }
  getExitInfo(): TerminalExitInfo | null {
    return this.exitInfo;
  }
  kill(): void {
    this.emitExit({ exitCode: null, signal: 15, lastOutputLines: [] });
  }
  async killAndWait(): Promise<void> {
    this.kill();
  }
  setTitle(): void {}
  serializeReplay(): ReturnType<LocalTerminalSession["serializeReplay"]> {
    return {
      metadata: {
        ...this.getSize(),
        retainedHistoryLines: 0,
        revision: 0,
        replayPreamble: this.getReplayPreamble(),
      },
      data: new Uint8Array(),
    };
  }
  captureLines(): ReturnType<LocalTerminalSession["captureLines"]> {
    return { lines: [...this.output], totalLines: this.output.length };
  }
  writeOutput(...lines: string[]): void {
    this.output.push(...lines);
  }
  emitExit(info: TerminalExitInfo): void {
    this.exitInfo = info;
    this.emit("exit", info);
  }
}

function manager(session: MemorySession, failure?: Error): LocalTerminalManager {
  return createStub<LocalTerminalManager>({
    async createTerminal() {
      if (failure) throw failure;
      return session;
    },
    async killTerminalAndWait() {
      await session.killAndWait();
    },
  } satisfies Pick<LocalTerminalManager, "createTerminal" | "killTerminalAndWait">);
}

beforeEach(() => {
  vi.clearAllMocks();
  boundary.mkdtemp.mockResolvedValue("/memory-tmp/job-1");
  boundary.rmdir.mockResolvedValue(undefined);
});

describe("local job service upstream AI70 Wave282", () => {
  it("starts a system job, trims output, and removes its empty temporary directory", async () => {
    const session = new MemorySession("job-1");
    const service = createLocalJobService({
      terminalManager: manager(session),
      createJobId: () => "job-1",
      now: () => Date.parse("2027-01-01T00:00:00.000Z"),
    });
    const started = await service.start({
      scope: "system",
      command: "memory-command",
      args: ["--flag"],
    });
    session.writeOutput("first", "last", "", "   ");
    session.emitExit({ exitCode: 0, signal: null, lastOutputLines: [] });
    const finished = await service.wait("job-1", 100);

    expect(started).toMatchObject({ status: "running", scope: "system", workspaceId: "" });
    expect(finished).toMatchObject({
      status: "succeeded",
      exitCode: 0,
      outputTail: ["first", "last"],
    });
    expect(boundary.mkdtemp).toHaveBeenCalledWith("/memory-tmp/qiandaolake-job-");
    expect(boundary.rmdir).toHaveBeenCalledWith("/memory-tmp/job-1");
  });

  it("records nonzero and signal exits with distinct errors and retains output", async () => {
    const session = new MemorySession("job-2");
    const service = createLocalJobService({
      terminalManager: manager(session),
      createJobId: () => "job-2",
    });
    await service.start({ scope: "system", command: "memory-command", args: [] });
    session.writeOutput("diagnostic");
    session.emitExit({ exitCode: 3, signal: null, lastOutputLines: [] });
    await expect(service.wait("job-2", 100)).resolves.toMatchObject({
      status: "failed",
      error: "Local job exited with code 3",
      outputTail: ["diagnostic"],
    });

    const signalSession = new MemorySession("job-3");
    const signalService = createLocalJobService({
      terminalManager: manager(signalSession),
      createJobId: () => "job-3",
    });
    await signalService.start({ scope: "system", command: "memory-command", args: [] });
    signalSession.emitExit({ exitCode: null, signal: 9, lastOutputLines: [] });
    await expect(signalService.wait("job-3", 100)).resolves.toMatchObject({
      status: "failed",
      error: "Local job exited without an exit code",
      signal: 9,
    });
  });

  it("cancels a running job, handles missing jobs, and keeps completed cancellation idempotent", async () => {
    const session = new MemorySession("job-cancel");
    const service = createLocalJobService({
      terminalManager: manager(session),
      createJobId: () => "job-cancel",
    });
    await service.start({ scope: "system", command: "memory-command", args: [], timeoutMs: 1000 });
    await expect(service.cancel("missing")).resolves.toBeNull();
    const canceled = await service.cancel("job-cancel");
    expect(canceled).toMatchObject({ status: "canceled", error: "Canceled by remote requester" });
    await expect(service.cancel("job-cancel")).resolves.toMatchObject({ status: "canceled" });
    await expect(service.wait("missing", 10)).resolves.toBeNull();
  });

  it("cleans up a failed system terminal creation and prunes completed retained jobs", async () => {
    const creationFailure = new Error("terminal unavailable");
    const failedService = createLocalJobService({
      terminalManager: manager(new MemorySession("failed"), creationFailure),
      createJobId: () => "failed",
    });
    await expect(
      failedService.start({ scope: "system", command: "memory-command", args: [] }),
    ).rejects.toBe(creationFailure);
    expect(boundary.rmdir).toHaveBeenCalledWith("/memory-tmp/job-1");

    const first = new MemorySession("job-1");
    const second = new MemorySession("job-2");
    const service = createLocalJobService({
      terminalManager: createStub<LocalTerminalManager>({
        async createTerminal({ id }) {
          return id === first.id ? first : second;
        },
      } satisfies Pick<LocalTerminalManager, "createTerminal">),
      createJobId: (() => {
        let id = 0;
        return () => `job-${++id}`;
      })(),
      maxRetainedJobs: 1,
    });
    await service.start({ scope: "system", command: "one", args: [] });
    first.emitExit({ exitCode: 0, signal: null, lastOutputLines: [] });
    expect(service.get(first.id)?.status).toBe("succeeded");
    await service.start({ scope: "system", command: "two", args: [] });
    expect(service.get(first.id)).toBeNull();
    expect(service.get(second.id)?.status).toBe("running");
    second.emitExit({ exitCode: 0, signal: null, lastOutputLines: [] });
  });
});
