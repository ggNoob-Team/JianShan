import { Command } from "commander";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { runAttachCommand } from "./attach.js";
import { runSendCommand } from "./send.js";
import { runLogsCommand } from "./logs.js";
import { runUpdateCommand } from "./update.js";

const mocks = vi.hoisted(() => ({
  connectToDaemon: vi.fn(),
  waitForStop: vi.fn(async () => undefined),
}));

vi.mock("../../utils/client.js", () => ({ connectToDaemon: mocks.connectToDaemon }));
vi.mock("../../utils/wait-for-stop.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../utils/wait-for-stop.js")>()),
  waitForStop: mocks.waitForStop,
}));

const daemonTarget = { kind: "endpoint" as const, host: "agent.test:6767" };
const agentId = "11111111-1111-4111-8111-111111111111";
const temporaryDirectories: string[] = [];

function agent(overrides: Partial<AgentSnapshotPayload> = {}): AgentSnapshotPayload {
  return {
    id: agentId,
    provider: "codex",
    cwd: "/repo",
    model: "gpt-5",
    title: "Build",
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:00:01.000Z",
    lastUserMessageAt: null,
    status: "running",
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    labels: { lane: "build" },
    archivedAt: null,
    ...overrides,
  };
}

const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

afterAll(() => {
  stdout.mockRestore();
  consoleLog.mockRestore();
  consoleError.mockRestore();
  consoleWarn.mockRestore();
});

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("agent attach, send, and update offline command behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stdout.mockClear();
    consoleLog.mockClear();
    consoleError.mockClear();
    consoleWarn.mockClear();
    delete process.env.PASEO_AGENT_ID;
  });

  it("surfaces daemon disconnect after printing projected history and cleans up", async () => {
    const unsubscribe = Object.assign(vi.fn(), { ready: Promise.resolve() });
    let stopConnection: ((state: { status: string; nextRetryAt: null }) => void) | undefined;
    const client = {
      fetchAgent: vi.fn(async () => ({ agent: agent() })),
      fetchAgentTimeline: vi.fn(async () => ({
        entries: [
          {
            timestamp: "2026-12-28T00:00:01.000Z",
            item: { type: "assistant_message" as const, text: "history", messageId: "m1" },
          },
        ],
      })),
      subscribeAgentTimeline: vi.fn(() => {
        stopConnection?.({ status: "disconnected", nextRetryAt: null });
        return unsubscribe;
      }),
      subscribeConnectionStatus: vi.fn(
        (callback: (state: { status: string; nextRetryAt: null }) => void) => {
          stopConnection = callback;
          return vi.fn();
        },
      ),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runAttachCommand(agentId, { daemonTarget }, new Command("test")),
    ).rejects.toMatchObject({
      code: "DAEMON_CONNECTION_LOST",
      message: "Lost connection to the daemon.",
    });

    expect(client.fetchAgentTimeline).toHaveBeenCalledWith(agentId, {
      direction: "tail",
      limit: 0,
      projection: "projected",
      timeout: 2000,
    });
    expect(stdout.mock.calls.map(([value]) => String(value)).join("")).toContain("history");
    expect(client.subscribeAgentTimeline).toHaveBeenCalledWith(agentId, expect.any(Function));
    expect(client.subscribeConnectionStatus).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it("follows logs until the stop signal and then unsubscribes cleanly", async () => {
    const unsubscribe = Object.assign(vi.fn(), { ready: Promise.resolve() });
    let stopConnection: ((state: { status: string; nextRetryAt: null }) => void) | undefined;
    const client = {
      fetchAgent: vi.fn(async () => ({ agent: agent() })),
      fetchAgentTimeline: vi.fn(async () => ({ entries: [] })),
      subscribeAgentTimeline: vi.fn(() => {
        stopConnection?.({ status: "disconnected", nextRetryAt: null });
        return unsubscribe;
      }),
      subscribeConnectionStatus: vi.fn(
        (callback: (state: { status: string; nextRetryAt: null }) => void) => {
          stopConnection = callback;
          return vi.fn();
        },
      ),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runLogsCommand(agentId, { daemonTarget, follow: true, tail: "0" }, new Command("test")),
    ).rejects.toMatchObject({ code: "DAEMON_CONNECTION_LOST" });

    expect(client.subscribeAgentTimeline).toHaveBeenCalledWith(agentId, expect.any(Function));
    expect(client.subscribeConnectionStatus).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it("sends a prompt file and image without waiting, then closes the client", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "paseo-agent-send-"));
    temporaryDirectories.push(directory);
    const promptFile = path.join(directory, "prompt.txt");
    const imageFile = path.join(directory, "screen.png");
    await writeFile(promptFile, "from file\n");
    await writeFile(imageFile, Buffer.from([137, 80, 78, 71]));
    const client = {
      sendAgentMessage: vi.fn(async () => ({ deliveryStatus: "queued" as const })),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runSendCommand(
      agentId,
      undefined,
      { daemonTarget, promptFile, image: [imageFile], wait: false },
      new Command("test"),
    );

    expect(client.sendAgentMessage).toHaveBeenCalledWith(agentId, "from file\n", {
      images: [{ data: Buffer.from([137, 80, 78, 71]).toString("base64"), mimeType: "image/png" }],
      sourceAgentId: undefined,
      activeTurnBehavior: undefined,
    });
    expect(result.data).toEqual({
      agentId,
      status: "queued",
      message: "Message queued for delivery after the current turn ends",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("rejects conflicting prompt sources before connecting", async () => {
    await expect(
      runSendCommand(agentId, "argument", { daemonTarget, prompt: "flag" }, new Command("test")),
    ).rejects.toMatchObject({
      code: "CONFLICTING_PROMPT_INPUT",
      message: "Provide exactly one of prompt argument, --prompt, or --prompt-file",
    });
    expect(mocks.connectToDaemon).not.toHaveBeenCalled();
  });

  it("returns a permission result after waiting for send completion", async () => {
    const client = {
      sendAgentMessage: vi.fn(async () => ({ deliveryStatus: "sent" as const })),
      waitForFinish: vi.fn(async () => ({ status: "permission" as const, final: agent() })),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runSendCommand(agentId, "continue", { daemonTarget }, new Command("test"));

    expect(client.waitForFinish).toHaveBeenCalledWith(agentId, 600000);
    expect(result.data).toEqual({
      agentId,
      status: "permission",
      message: "Agent is waiting for permission",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("updates metadata and renders provider notices", async () => {
    const updated = agent({
      title: "Renamed",
      labels: { lane: "build", owner: "qa" },
      effectiveThinkingOptionId: "high",
    });
    const client = {
      fetchAgent: vi
        .fn()
        .mockResolvedValueOnce({ agent: agent() })
        .mockResolvedValueOnce({ agent: updated }),
      updateAgent: vi.fn(async () => undefined),
      setAgentThinkingOption: vi.fn(),
      getLastServerInfoMessage: vi.fn(() => ({ features: { agentThinkingUpdate: true } })),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runUpdateCommand(
      agentId,
      { daemonTarget, name: " Renamed ", label: ["owner=qa"] },
      new Command("test"),
    );

    expect(client.updateAgent).toHaveBeenCalledWith(agentId, {
      name: "Renamed",
      labels: { owner: "qa" },
    });
    expect(result.data).toEqual({
      agentId,
      name: "Renamed",
      labels: "lane=build,owner=qa",
      thinkingOptionId: "high",
      noticeType: null,
      notice: null,
    });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("requires the thinking-update capability and closes after a failed update", async () => {
    const client = {
      fetchAgent: vi.fn(async () => ({ agent: agent() })),
      updateAgent: vi.fn(),
      setAgentThinkingOption: vi.fn(),
      getLastServerInfoMessage: vi.fn(() => ({ features: { agentThinkingUpdate: false } })),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runUpdateCommand(agentId, { daemonTarget, thinking: "high" }, new Command("test")),
    ).rejects.toMatchObject({
      code: "DAEMON_UPDATE_REQUIRED",
      message: "Update the host to use agent thinking updates.",
    });
    expect(client.setAgentThinkingOption).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });
});
