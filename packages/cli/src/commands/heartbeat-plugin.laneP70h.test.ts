import { Command } from "commander";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHeartbeatCommand } from "./heartbeat/index.js";
import { runPluginInitCommand } from "./plugin/index.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const mocks = vi.hoisted(() => ({ connectScheduleClient: vi.fn() }));

vi.mock("./schedule/shared.js", async () => {
  const actual =
    await vi.importActual<typeof import("./schedule/shared.js")>("./schedule/shared.js");
  return { ...actual, connectScheduleClient: mocks.connectScheduleClient };
});

const daemonTarget = { kind: "endpoint" as const, host: "agent.test:6767" };
const agentId = "agent-heartbeat";
const schedule = {
  id: "heartbeat-1",
  name: "Nightly review",
  cadence: { type: "cron" as const, expression: "0 2 * * *", timezone: "UTC" },
  target: { type: "agent" as const, agentId },
  status: "active" as const,
  nextRunAt: "2026-12-29T02:00:00.000Z",
  lastRunAt: null,
};

const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

afterAll(() => {
  stdout.mockRestore();
  stderr.mockRestore();
});

describe("heartbeat and plugin command boundaries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stdout.mockClear();
    stderr.mockClear();
    process.env.PASEO_AGENT_ID = agentId;
  });

  it("creates a heartbeat with trimmed prompt, cron options, and owned target", async () => {
    const client = {
      scheduleCreate: vi.fn(async () => ({ schedule, error: null })),
      close: vi.fn(async () => undefined),
    };
    mocks.connectScheduleClient.mockResolvedValue({ client, host: daemonTarget.host });

    const command = createHeartbeatCommand();
    await command.parseAsync(
      [
        "create",
        "  check the build  ",
        "--cron",
        " 0 2 * * * ",
        "--timezone",
        " UTC ",
        "--name",
        " Nightly review ",
        "--max-runs",
        "3",
        "--host",
        daemonTarget.host,
        "--json",
      ],
      { from: "user" },
    );

    expect(client.scheduleCreate).toHaveBeenCalledWith({
      prompt: "check the build",
      cadence: { type: "cron", expression: "0 2 * * *", timezone: "UTC" },
      target: { type: "agent", agentId },
      name: "Nightly review",
      maxRuns: 3,
    });
    expect(stdout).toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("updates and deletes only a heartbeat owned by the caller", async () => {
    const client = {
      scheduleInspect: vi.fn(async () => ({ schedule, error: null })),
      scheduleUpdate: vi.fn(async () => ({
        schedule: { ...schedule, cadence: { ...schedule.cadence, expression: "0 3 * * *" } },
        error: null,
      })),
      scheduleDelete: vi.fn(async () => ({ scheduleId: schedule.id, error: null })),
      close: vi.fn(async () => undefined),
    };
    mocks.connectScheduleClient.mockResolvedValue({ client, host: daemonTarget.host });

    const update = createHeartbeatCommand();
    await update.parseAsync(
      ["update", schedule.id, "--cron", "0 3 * * *", "--host", daemonTarget.host, "--json"],
      { from: "user" },
    );
    expect(client.scheduleInspect).toHaveBeenCalledWith({ id: schedule.id });
    expect(client.scheduleUpdate).toHaveBeenCalledWith({
      id: schedule.id,
      cadence: { type: "cron", expression: "0 3 * * *" },
    });

    const remove = createHeartbeatCommand();
    await remove.parseAsync(["delete", schedule.id, "--host", daemonTarget.host, "--json"], {
      from: "user",
    });
    expect(client.scheduleDelete).toHaveBeenCalledWith({ id: schedule.id });
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it("scaffolds a plugin in an isolated directory and returns its manifest contract", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "paseo-cli-plugin-laneP70h-"));
    try {
      const directory = path.join(parent, "review-plugin");
      const result = await runPluginInitCommand(directory, { daemonTarget }, new Command("plugin"));
      expect(result.type).toBe("single");
      expect(result.data.id).toBe("review-plugin");
      expect(result.data.directory).toBe(directory);
      const manifest = JSON.parse(
        await readFile(path.join(directory, "paseo-plugin.json"), "utf8"),
      );
      expect(manifest.id).toBe("review-plugin");
      expect(manifest.requirements.paseo).toMatch(/^>=/);
      expect(await readFile(path.join(directory, "index.client.tsx"), "utf8")).toContain(
        "GreetingScreen",
      );
      expect(await readFile(path.join(directory, "index.server.ts"), "utf8")).toContain(
        "PluginServerContext",
      );
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});
