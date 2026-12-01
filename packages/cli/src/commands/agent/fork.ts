import type { Command } from "commander";
import type {
  AgentForkContextOptions,
  AgentForkContextPayload,
  CreateAgentRequestOptions,
  FetchAgentResult,
  FetchAgentTimelinePayload,
} from "@getpaseo/client/internal/daemon-client";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { buildAgentDeepLink } from "@getpaseo/protocol/agent-deep-link";
import { connectToDaemon } from "../../utils/client.js";
import type {
  CommandError,
  CommandOptions,
  OutputSchema,
  SingleResult,
} from "../../output/index.js";

export interface AgentForkBoundary {
  boundaryMessageId?: string;
  boundaryCursor?: { epoch: string; seq: number };
}

export interface AgentForkOptions extends AgentForkBoundary {
  title?: string;
  prompt?: string;
  snapshotOnly?: boolean;
}

export interface AgentForkClient {
  getLastServerInfoMessage(): { serverId?: string } | null;
  fetchAgent(agentId: string): Promise<FetchAgentResult | null>;
  fetchAgentTimeline(
    agentId: string,
    options: { direction: "tail"; limit: number; projection: "projected" },
  ): Promise<FetchAgentTimelinePayload>;
  buildAgentForkContext(
    agentId: string,
    options: AgentForkContextOptions,
  ): Promise<AgentForkContextPayload>;
  createAgent(options: CreateAgentRequestOptions): Promise<AgentSnapshotPayload>;
}

export interface AgentForkResult {
  sourceAgentId: string;
  agentId?: string;
  workspaceId?: string;
  provider?: string;
  providerSessionId?: string;
  serverId: string;
  deepLink?: string;
  itemCount: number;
  boundaryMessageId?: string;
  boundaryCursor?: { epoch: string; seq: number };
  context?: string;
}

const DEFAULT_PROMPT =
  "这是从历史对话分叉出的新分支。请先阅读上下文，不要继续执行历史中的未完成任务，等待我的下一条明确指令。";

const forkSchema: OutputSchema<AgentForkResult> = {
  idField: "agentId",
  columns: [
    { header: "SOURCE AGENT", field: "sourceAgentId" },
    { header: "NEW AGENT", field: "agentId" },
    { header: "WORKSPACE", field: "workspaceId" },
    { header: "DEEP LINK", field: "deepLink" },
  ],
};

export function addForkOptions(command: Command): Command {
  return command
    .description("Fork an agent conversation at a message boundary")
    .argument("<id>", "Source agent ID, prefix, or title")
    .option("--message-id <id>", "Assistant message ID to use as the fork boundary")
    .option("--cursor-epoch <epoch>", "Timeline epoch for the fork boundary")
    .option("--cursor-seq <seq>", "Timeline sequence for the fork boundary")
    .option("--title <title>", "Title for the new forked agent")
    .option("--prompt <text>", "Initial instruction for the forked agent")
    .option("--snapshot-only", "Return the fork context without creating an agent");
}

export async function resolveLatestAssistantBoundary(
  client: AgentForkClient,
  agentId: string,
): Promise<Required<AgentForkBoundary>> {
  const timeline = await client.fetchAgentTimeline(agentId, {
    direction: "tail",
    limit: 50,
    projection: "projected",
  });
  const latest = [...timeline.entries]
    .toReversed()
    .find((entry) => entry.item.type === "assistant_message");
  if (!latest) {
    throw {
      code: "FORK_BOUNDARY_NOT_FOUND",
      message: "No assistant message is available for this agent.",
    } satisfies CommandError;
  }
  const messageId = latest.item.type === "assistant_message" ? latest.item.messageId?.trim() : "";
  return {
    boundaryMessageId: messageId ?? "",
    boundaryCursor: { epoch: timeline.epoch, seq: latest.seqEnd },
  };
}

async function resolveRequestBoundary(
  client: AgentForkClient,
  agentId: string,
  options: AgentForkOptions,
): Promise<AgentForkBoundary> {
  if (options.boundaryMessageId || options.boundaryCursor) {
    return {
      boundaryMessageId: options.boundaryMessageId,
      boundaryCursor: options.boundaryCursor,
    };
  }
  return resolveLatestAssistantBoundary(client, agentId);
}

function requireServerId(client: AgentForkClient): string {
  const serverId = client.getLastServerInfoMessage()?.serverId?.trim() ?? "";
  if (!serverId) {
    throw {
      code: "SERVER_ID_UNAVAILABLE",
      message: "The daemon did not report a server ID.",
    } satisfies CommandError;
  }
  return serverId;
}

function buildForkBaseResult(
  source: AgentSnapshotPayload,
  serverId: string,
  context: AgentForkContextPayload,
  boundary: AgentForkBoundary,
): AgentForkResult {
  return {
    sourceAgentId: source.id,
    workspaceId: source.workspaceId,
    provider: source.provider,
    providerSessionId: source.runtimeInfo?.sessionId ?? source.persistence?.sessionId ?? undefined,
    serverId,
    itemCount: context.itemCount,
    boundaryMessageId: context.boundaryMessageId ?? boundary.boundaryMessageId,
    boundaryCursor: context.boundaryCursor ?? boundary.boundaryCursor,
  };
}

async function createForkedAgent(
  client: AgentForkClient,
  source: AgentSnapshotPayload,
  context: AgentForkContextPayload,
  options: AgentForkOptions,
): Promise<AgentSnapshotPayload> {
  return client.createAgent({
    provider: source.provider,
    cwd: source.cwd,
    workspaceId: source.workspaceId,
    title: options.title?.trim() || `Fork: ${source.title ?? source.id.slice(0, 8)}`,
    modeId: source.currentModeId ?? source.runtimeInfo?.modeId ?? undefined,
    model: source.runtimeInfo?.model ?? source.model ?? undefined,
    thinkingOptionId:
      source.effectiveThinkingOptionId ?? source.runtimeInfo?.thinkingOptionId ?? undefined,
    initialPrompt: options.prompt?.trim() || DEFAULT_PROMPT,
    attachments: [context.attachment!],
    labels: { "paseo.forkedFromAgentId": source.id },
  });
}

export async function forkAgentAtBoundary(
  client: AgentForkClient,
  agentId: string,
  options: AgentForkOptions = {},
): Promise<AgentForkResult> {
  const sourceResult = await client.fetchAgent(agentId);
  if (!sourceResult) {
    throw {
      code: "AGENT_NOT_FOUND",
      message: `Agent not found: ${agentId}`,
    } satisfies CommandError;
  }
  const source = sourceResult.agent;
  const boundary = await resolveRequestBoundary(client, source.id, options);
  const context = await client.buildAgentForkContext(source.id, {
    ...(boundary.boundaryMessageId ? { boundaryMessageId: boundary.boundaryMessageId } : {}),
    ...(boundary.boundaryCursor ? { boundaryCursor: boundary.boundaryCursor } : {}),
  });
  if (context.error || !context.attachment) {
    throw {
      code: "FORK_CONTEXT_FAILED",
      message: context.error ?? "The selected fork context is unavailable.",
    } satisfies CommandError;
  }
  const serverId = requireServerId(client);
  const baseResult = buildForkBaseResult(source, serverId, context, boundary);
  if (options.snapshotOnly) return { ...baseResult, context: context.attachment.text };

  const forked = await createForkedAgent(client, source, context, options);
  return {
    ...baseResult,
    agentId: forked.id,
    workspaceId: forked.workspaceId,
    deepLink: buildAgentDeepLink({ serverId, agentId: forked.id }),
  };
}

function parseBoundary(options: CommandOptions): AgentForkBoundary {
  const epoch = typeof options.cursorEpoch === "string" ? options.cursorEpoch.trim() : "";
  const rawSeq = options.cursorSeq;
  if (!epoch && rawSeq === undefined) return {};
  if (!epoch || rawSeq === undefined) {
    throw {
      code: "INVALID_FORK_CURSOR",
      message: "--cursor-epoch and --cursor-seq must be provided together.",
    } satisfies CommandError;
  }
  const seq = Number.parseInt(String(rawSeq), 10);
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw {
      code: "INVALID_FORK_CURSOR",
      message: "--cursor-seq must be a non-negative integer.",
    } satisfies CommandError;
  }
  return { boundaryCursor: { epoch, seq } };
}

export async function runForkCommand(
  agentId: string,
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<AgentForkResult>> {
  const trimmed = agentId.trim();
  if (!trimmed) {
    throw { code: "MISSING_AGENT_ID", message: "Agent ID is required." } satisfies CommandError;
  }
  const client = await connectToDaemon({ target: options.daemonTarget });
  try {
    const boundary = parseBoundary(options);
    const messageId = typeof options.messageId === "string" ? options.messageId.trim() : "";
    const result = await forkAgentAtBoundary(client, trimmed, {
      ...boundary,
      ...(messageId ? { boundaryMessageId: messageId } : {}),
      title: typeof options.title === "string" ? options.title : undefined,
      prompt: typeof options.prompt === "string" ? options.prompt : undefined,
      snapshotOnly: options.snapshotOnly === true,
    });
    return { type: "single", data: result, schema: forkSchema };
  } finally {
    await client.close().catch(() => {});
  }
}
