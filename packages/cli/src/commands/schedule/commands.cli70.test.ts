import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { selectDaemonTarget } from "../../utils/daemon-target.js";
import type {
  ScheduleDaemonClient,
  ScheduleListItem,
  ScheduleRecord,
  ScheduleRunRecord,
} from "./types.js";
import { runCreateCommand } from "./create.js";
import { runDeleteCommand } from "./delete.js";
import { runInspectCommand } from "./inspect.js";
import { runLogsCommand } from "./logs.js";
import { runLsCommand } from "./ls.js";
import { runPauseCommand } from "./pause.js";
import { runResumeCommand } from "./resume.js";
import { runRunOnceCommand } from "./run-once.js";
import { runUpdateCommand } from "./update.js";

const mocks = vi.hoisted(() => ({
  connectToDaemon: vi.fn(),
  getDaemonHost: vi.fn(() => "ws://example.test:6767"),
}));

vi.mock("../../utils/client.js", () => ({
  connectToDaemon: mocks.connectToDaemon,
  getDaemonHost: mocks.getDaemonHost,
}));

const daemonTarget = selectDaemonTarget({ home: process.cwd() }, {});
const scheduleId = "schedule-123";
const agentId = "abcdefghi-1234-4567-8901-abcdefghijkl";

const listItem = {
  id: scheduleId,
  name: "Nightly checks",
  cadence: { type: "cron", expression: "0 9 * * *", timezone: "UTC" },
  target: { type: "new-agent", config: { provider: "codex", model: "gpt-5", cwd: "/repo" } },
  status: "active",
  createdAt: "2026-12-28T00:00:00.000Z",
  updatedAt: "2026-12-28T00:01:00.000Z",
  nextRunAt: "2026-12-29T09:00:00.000Z",
  lastRunAt: null,
  pausedAt: null,
  expiresAt: null,
  maxRuns: 3,
} satisfies ScheduleListItem;

const record = {
  ...listItem,
  prompt: "run the checks",
  runs: [],
} satisfies ScheduleRecord;

const pausedItem = { ...listItem, status: "paused" } satisfies ScheduleListItem;

const run = {
  id: "run-123456789",
  scheduledFor: "2026-12-28T09:00:00.000Z",
  startedAt: "2026-12-28T09:00:01.000Z",
  endedAt: "2026-12-28T09:00:04.000Z",
  status: "succeeded",
  agentId,
  output: "all green",
  error: null,
} satisfies ScheduleRunRecord;

function createClient(): ScheduleDaemonClient & {
  scheduleCreate: ReturnType<typeof vi.fn>;
  scheduleList: ReturnType<typeof vi.fn>;
  scheduleInspect: ReturnType<typeof vi.fn>;
  scheduleLogs: ReturnType<typeof vi.fn>;
  schedulePause: ReturnType<typeof vi.fn>;
  scheduleResume: ReturnType<typeof vi.fn>;
  scheduleDelete: ReturnType<typeof vi.fn>;
  scheduleRunOnce: ReturnType<typeof vi.fn>;
  scheduleUpdate: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
} {
  return {
    scheduleCreate: vi.fn(async () => ({ requestId: "req", schedule: listItem, error: null })),
    scheduleList: vi.fn(async () => ({ requestId: "req", schedules: [listItem], error: null })),
    scheduleInspect: vi.fn(async () => ({ requestId: "req", schedule: record, error: null })),
    scheduleLogs: vi.fn(async () => ({ requestId: "req", runs: [run], error: null })),
    schedulePause: vi.fn(async () => ({
      requestId: "req",
      schedule: pausedItem,
      error: null,
    })),
    scheduleResume: vi.fn(async () => ({ requestId: "req", schedule: listItem, error: null })),
    scheduleDelete: vi.fn(async () => ({ requestId: "req", scheduleId, error: null })),
    scheduleRunOnce: vi.fn(async () => ({ requestId: "req", schedule: record, error: null })),
    scheduleUpdate: vi.fn(async () => ({ requestId: "req", schedule: record, error: null })),
    close: vi.fn(async () => undefined),
  };
}

describe("schedule CLI command behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDaemonHost.mockReturnValue("ws://example.test:6767");
  });

  it("creates a schedule with a trimmed prompt, cadence, and provider config", async () => {
    const client = createClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runCreateCommand(
      "  run the checks  ",
      {
        daemonTarget,
        every: "1h",
        provider: "codex/gpt-5",
        cwd: "/repo",
        name: "  Nightly checks  ",
      },
      new Command("test"),
    );

    expect(client.scheduleCreate).toHaveBeenCalledWith({
      prompt: "run the checks",
      name: "Nightly checks",
      cadence: { type: "cron", expression: "0 * * * *" },
      target: { type: "new-agent", config: { provider: "codex", model: "gpt-5", cwd: "/repo" } },
      runOnCreate: false,
    });
    expect(result.data.id).toBe(scheduleId);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("rejects an empty schedule prompt before connecting", async () => {
    await expect(
      runCreateCommand("   ", { daemonTarget, every: "1h" }, new Command("test")),
    ).rejects.toMatchObject({ code: "INVALID_PROMPT", message: "Schedule prompt cannot be empty" });
    expect(mocks.connectToDaemon).not.toHaveBeenCalled();
  });

  it("lists only new-agent schedules and maps a daemon failure", async () => {
    const client = createClient();
    const self = { ...listItem, id: "self-schedule", target: { type: "agent", agentId } };
    client.scheduleList.mockResolvedValue({
      requestId: "req",
      schedules: [listItem, self],
      error: null,
    });
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runLsCommand({ daemonTarget }, new Command("test"));

    expect(result.data.length).toBe(1);
    expect(result.data[0]).toMatchObject({ id: scheduleId, target: "new-agent:codex/gpt-5" });

    client.scheduleList.mockResolvedValue({
      requestId: "req",
      schedules: [],
      error: "storage unavailable",
    });
    await expect(runLsCommand({ daemonTarget }, new Command("test"))).rejects.toMatchObject({
      code: "SCHEDULE_LIST_FAILED",
      message: "Failed to list schedules: storage unavailable",
    });
  });

  it("runs inspect, logs, pause, resume, and run-once through the shared schedule client", async () => {
    const client = createClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    const inspected = await runInspectCommand(scheduleId, { daemonTarget }, new Command("test"));
    expect(inspected.data.find((row) => row.key === "Prompt")?.value).toBe("run the checks");

    const logs = await runLogsCommand(scheduleId, { daemonTarget }, new Command("test"));
    expect(logs.data).toEqual([
      {
        id: run.id,
        status: run.status,
        startedAt: run.startedAt,
        agentId: agentId.slice(0, 7),
        output: "all green",
        error: null,
      },
    ]);

    const paused = await runPauseCommand(scheduleId, { daemonTarget }, new Command("test"));
    expect(paused.data.status).toBe("paused");
    const resumed = await runResumeCommand(scheduleId, { daemonTarget }, new Command("test"));
    expect(resumed.data.status).toBe("active");
    const ran = await runRunOnceCommand(scheduleId, { daemonTarget }, new Command("test"));
    expect(ran.data.id).toBe(scheduleId);

    expect(client.scheduleInspect).toHaveBeenCalledTimes(5);
    expect(client.scheduleLogs).toHaveBeenCalledOnce();
    expect(client.schedulePause).toHaveBeenCalledOnce();
    expect(client.scheduleResume).toHaveBeenCalledOnce();
    expect(client.scheduleRunOnce).toHaveBeenCalledOnce();
    expect(client.close).toHaveBeenCalledTimes(5);
  });

  it("rejects inspection of a non-new-agent schedule", async () => {
    const client = createClient();
    client.scheduleInspect.mockResolvedValue({
      requestId: "req",
      schedule: { ...record, target: { type: "agent", agentId } },
      error: null,
    });
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runInspectCommand(scheduleId, { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "SCHEDULE_INSPECT_FAILED",
      message: `Failed to inspect schedule: Schedule not found: ${scheduleId}`,
    });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("updates and deletes a schedule with the expected wire inputs", async () => {
    const client = createClient();
    mocks.connectToDaemon.mockResolvedValue(client);

    const updated = await runUpdateCommand(
      scheduleId,
      {
        daemonTarget,
        prompt: "  updated prompt  ",
        name: "  Updated  ",
        provider: "claude/sonnet",
        mode: "  plan  ",
        cwd: " /workspace ",
        maxRuns: "4",
        expiresIn: "1h",
      },
      new Command("test"),
    );
    expect(client.scheduleUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: scheduleId,
        name: "Updated",
        prompt: "updated prompt",
        newAgentConfig: { provider: "claude", model: "sonnet", modeId: "plan", cwd: "/workspace" },
        maxRuns: 4,
      }),
    );
    expect(updated.data.find((row) => row.key === "Name")?.value).toBe("Nightly checks");

    const deleted = await runDeleteCommand(scheduleId, { daemonTarget }, new Command("test"));
    expect(client.scheduleDelete).toHaveBeenCalledWith({ id: scheduleId });
    expect(deleted.data).toEqual({ id: scheduleId, status: "deleted" });
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it("wraps a schedule action error and always closes the client", async () => {
    const client = createClient();
    client.schedulePause.mockResolvedValue({
      requestId: "req",
      schedule: null,
      error: "already paused",
    });
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runPauseCommand(scheduleId, { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "SCHEDULE_PAUSE_FAILED",
      message: `Failed to pause schedule: already paused`,
    });
    expect(client.close).toHaveBeenCalledOnce();
  });
});
