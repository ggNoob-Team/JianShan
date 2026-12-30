import { Command } from "commander";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type {
  FetchAgentTimelineOptions,
  FetchAgentTimelinePayload,
} from "@getpaseo/client/internal/daemon-client";
import {
  resolveExistingRunWorkspace,
  resolveStructuredResponseMessage,
  runRunCommand,
  type AgentRunOptions,
} from "./run.js";

const mocks = vi.hoisted(() => ({
  connectToDaemon: vi.fn(),
  resolveCallerAgentId: vi.fn(async () => undefined),
}));

vi.mock("../../utils/client.js", () => ({ connectToDaemon: mocks.connectToDaemon }));
vi.mock("../../utils/caller-agent.js", () => ({
  resolveCallerAgentId: mocks.resolveCallerAgentId,
}));

const daemonTarget = { kind: "endpoint" as const, host: "agent.test:6767" };
const agentId = "11111111-1111-4111-8111-111111111111";
const workspaceId = "workspace-1";
const temporaryDirectories: string[] = [];

function makeAgent(overrides: Partial<AgentSnapshotPayload> = {}): AgentSnapshotPayload {
  return {
    id: agentId,
    provider: "codex",
    cwd: "/repo",
    workspaceId,
    model: "gpt-5",
    title: "Recovery agent",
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
    labels: {},
    archivedAt: null,
    ...overrides,
  };
}

function createExistingWorkspaceClient(agent = makeAgent()) {
  return {
    fetchWorkspaces: vi.fn(async () => ({
      entries: [{ id: workspaceId, workspaceDirectory: "/repo" }],
      pageInfo: { nextCursor: null as string | null },
    })),
    createWorkspace: vi.fn(),
    createAgent: vi.fn(async () => agent),
    waitForFinish: vi.fn(),
    close: vi.fn(async () => undefined),
  };
}

function timelineEntry(
  item: AgentTimelineItem,
  seq: number,
): FetchAgentTimelinePayload["entries"][number] {
  return {
    provider: "codex",
    item,
    timestamp: `2026-12-28T00:00:0${seq}.000Z`,
    seqStart: seq,
    seqEnd: seq,
    sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
    collapsed: [],
  };
}

function timelinePayload(entries: FetchAgentTimelinePayload["entries"]): FetchAgentTimelinePayload {
  return {
    requestId: "request-1",
    agentId,
    agent: null,
    direction: "tail",
    projection: "projected",
    epoch: "epoch-1",
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq: 0, maxSeq: entries.length, nextSeq: entries.length },
    startCursor: null,
    endCursor: null,
    hasOlder: false,
    hasNewer: false,
    entries,
    error: null,
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("agent run recovery and structured-output boundaries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns a trimmed direct structured response without reading the timeline", async () => {
    const fetchAgentTimeline = vi.fn(
      async (
        _id: string,
        _options?: FetchAgentTimelineOptions,
      ): Promise<FetchAgentTimelinePayload> => timelinePayload([]),
    );

    await expect(
      resolveStructuredResponseMessage({
        client: { fetchAgentTimeline },
        agentId,
        lastMessage: '  {"answer":"ready"}  ',
      }),
    ).resolves.toBe('{"answer":"ready"}');
    expect(fetchAgentTimeline).not.toHaveBeenCalled();
  });

  it("walks the timeline backwards to find the latest non-empty assistant message", async () => {
    const fetchAgentTimeline = vi.fn(
      async (
        _id: string,
        _options?: FetchAgentTimelineOptions,
      ): Promise<FetchAgentTimelinePayload> =>
        timelinePayload([
          timelineEntry({ type: "assistant_message", text: "first", messageId: "m1" }, 1),
          timelineEntry(
            {
              type: "tool_call",
              callId: "tool",
              name: "shell",
              status: "completed",
              error: null,
              detail: { type: "unknown", input: "", output: "" },
            },
            2,
          ),
          timelineEntry({ type: "assistant_message", text: "   ", messageId: "m2" }, 3),
          timelineEntry(
            { type: "assistant_message", text: "  latest result  ", messageId: "m3" },
            4,
          ),
        ]),
    );

    await expect(
      resolveStructuredResponseMessage({
        client: { fetchAgentTimeline },
        agentId,
        lastMessage: null,
      }),
    ).resolves.toBe("latest result");
    expect(fetchAgentTimeline).toHaveBeenCalledWith(agentId, { direction: "tail", limit: 200 });
  });

  it("turns timeline transport failure and an empty timeline into a missing response", async () => {
    const failing = vi.fn(
      async (
        _id: string,
        _options?: FetchAgentTimelineOptions,
      ): Promise<FetchAgentTimelinePayload> => {
        throw new Error("timeline unavailable");
      },
    );
    await expect(
      resolveStructuredResponseMessage({
        client: { fetchAgentTimeline: failing },
        agentId,
        lastMessage: null,
      }),
    ).resolves.toBeNull();

    const empty = vi.fn(
      async (
        _id: string,
        _options?: FetchAgentTimelineOptions,
      ): Promise<FetchAgentTimelinePayload> => timelinePayload([]),
    );
    await expect(
      resolveStructuredResponseMessage({
        client: { fetchAgentTimeline: empty },
        agentId,
        lastMessage: "",
      }),
    ).resolves.toBeNull();
  });

  it("resolves an exact existing workspace and reports a missing workspace", async () => {
    const fetchWorkspaces = vi.fn(async () => ({
      entries: [
        { id: "other", workspaceDirectory: "/other" },
        { id: workspaceId, workspaceDirectory: "/repo" },
      ],
      pageInfo: { nextCursor: null as string | null },
    }));

    await expect(resolveExistingRunWorkspace({ fetchWorkspaces }, workspaceId)).resolves.toEqual({
      id: workspaceId,
      cwd: "/repo",
    });
    expect(fetchWorkspaces).toHaveBeenCalledWith({
      filter: { query: workspaceId },
      page: { limit: 200 },
    });

    const missing = vi.fn(async () => ({
      entries: [],
      pageInfo: { nextCursor: null as string | null },
    }));
    await expect(
      resolveExistingRunWorkspace({ fetchWorkspaces: missing }, workspaceId),
    ).rejects.toMatchObject({
      code: "WORKSPACE_NOT_FOUND",
      message: `Workspace not found: ${workspaceId}`,
    });
  });

  it("rejects invalid run inputs before opening a daemon connection", async () => {
    const command = new Command("test");

    await expect(
      runRunCommand("   ", { daemonTarget, provider: "codex" }, command),
    ).rejects.toMatchObject({
      code: "MISSING_PROMPT",
      message: "A prompt is required",
    });
    await expect(
      runRunCommand(
        "extract",
        { daemonTarget, provider: "codex", wait: false, outputSchema: "{}" },
        command,
      ),
    ).rejects.toMatchObject({
      code: "INVALID_OPTIONS",
      message: "--output-schema cannot be used with --no-wait",
    });
    await expect(
      runRunCommand(
        "extract",
        { daemonTarget, provider: "codex", newWorkspace: "container" },
        command,
      ),
    ).rejects.toMatchObject({
      code: "INVALID_OPTIONS",
      message: "Unsupported new workspace kind: container",
    });
    expect(mocks.connectToDaemon).not.toHaveBeenCalled();
  });

  it("creates a worktree workspace, starts an agent, and returns immediately when no-wait is selected", async () => {
    const created = makeAgent({ cwd: "/tmp/worktree", status: "running" });
    const client = {
      createWorkspace: vi.fn(async (input: { source: Record<string, unknown> }) => ({
        workspace: {
          id: workspaceId,
          name: "feature",
          workspaceDirectory: "/tmp/worktree",
          gitRuntime: { currentBranch: "feature/cli" },
        },
        error: null,
        setupSkippedReason: null,
        receivedSource: input.source,
      })),
      createAgent: vi.fn(async () => created),
      waitForFinish: vi.fn(),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    const options: AgentRunOptions = {
      daemonTarget,
      provider: "codex/gpt-5",
      wait: false,
      newWorkspace: "worktree",
      worktreeMode: "branch-off",
      newBranch: "feature/cli",
      base: "main",
      cwd: "/repo",
      title: "CLI recovery",
    };
    const result = await runRunCommand("finish the CLI recovery", options, new Command("test"));

    expect(client.createWorkspace).toHaveBeenCalledWith({
      source: {
        kind: "worktree",
        cwd: "/repo",
        action: "branch-off",
        branchName: "feature/cli",
        baseBranch: "main",
      },
    });
    expect(client.createAgent).toHaveBeenCalledWith({
      provider: "codex",
      cwd: "/tmp/worktree",
      workspaceId,
      callerAgentId: undefined,
      title: "CLI recovery",
      modeId: undefined,
      model: "gpt-5",
      thinkingOptionId: undefined,
      initialPrompt: "finish the CLI recovery",
      images: undefined,
      env: undefined,
      labels: undefined,
    });
    expect(result.data).toEqual({
      agentId,
      status: "running",
      provider: "codex",
      cwd: "/tmp/worktree",
      title: "Recovery agent",
    });
    expect(client.waitForFinish).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("closes the daemon client and preserves a workspace creation failure", async () => {
    const client = {
      createWorkspace: vi.fn(async () => ({ workspace: null, error: "worktree setup failed" })),
      createAgent: vi.fn(),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(client);

    await expect(
      runRunCommand(
        "try the worktree",
        {
          daemonTarget,
          provider: "codex",
          newWorkspace: "worktree",
          worktreeMode: "checkout-branch",
          branch: "missing-branch",
          cwd: "/repo",
        },
        new Command("test"),
      ),
    ).rejects.toMatchObject({
      code: "WORKSPACE_CREATE_FAILED",
      message: "worktree setup failed",
    });
    expect(client.createAgent).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("maps a timed-out foreground run to a visible timeout result", async () => {
    const created = makeAgent({ status: "running" });
    const client = createExistingWorkspaceClient(created);
    client.waitForFinish.mockResolvedValue({ status: "timeout", final: created });
    mocks.connectToDaemon.mockResolvedValue(client);

    const result = await runRunCommand(
      "wait for checks",
      { daemonTarget, provider: "codex", workspace: workspaceId, waitTimeout: "5s" },
      new Command("test"),
    );

    expect(client.waitForFinish).toHaveBeenCalledWith(agentId, 5000);
    expect(result.data).toEqual({
      agentId,
      status: "timeout",
      provider: "codex",
      cwd: "/repo",
      title: "Recovery agent",
    });
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("rejects malformed output schema JSON from an isolated temporary file before connecting", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "paseo-run-schema-laneH70g-"));
    temporaryDirectories.push(directory);
    const schemaPath = path.join(directory, "schema.json");
    await writeFile(schemaPath, "{ not valid json");

    await expect(
      runRunCommand(
        "return one answer",
        { daemonTarget, provider: "codex", outputSchema: schemaPath },
        new Command("test"),
      ),
    ).rejects.toMatchObject({
      code: "INVALID_OUTPUT_SCHEMA",
      message: "Failed to parse output schema JSON",
    });
    expect(mocks.connectToDaemon).not.toHaveBeenCalled();
  });
});
