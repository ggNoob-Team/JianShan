import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  DreamDirectionSnapshotSchema,
  DreamEvolutionForkSchema,
  DreamEvolutionSnapshotSchema,
  type DreamDirectionSnapshot,
  type DreamEvolutionFork,
  type DreamEvolutionSnapshot,
} from "@getpaseo/protocol/dream-evolution";

export interface DreamEvolutionQuery {
  workspaceName: string | null;
  agentId: string;
  page: number;
  pageSize: number;
  includeHeartbeats: boolean;
}

export interface DreamDirectionQuery {
  workspaceName: string | null;
  agentId: string;
  page: number;
  pageSize: number;
  includeInferred: boolean;
}

export interface DreamEvolutionForkInput {
  direction?: string;
  directionNodeId?: string;
  progressId?: string;
  nodeId?: string;
}

export interface DreamEvolutionMcpConnection {
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

export type DreamEvolutionMcpConnector = () => Promise<DreamEvolutionMcpConnection>;

export type DreamEvolutionFallback = (
  taskId: string,
  query: DreamEvolutionQuery,
) => Promise<DreamEvolutionSnapshot>;

export interface DreamEvolutionReader {
  get(query: DreamEvolutionQuery): Promise<DreamEvolutionSnapshot>;
  getDirection(query: DreamDirectionQuery): Promise<DreamDirectionSnapshot>;
  fork(query: DreamEvolutionQuery, input: DreamEvolutionForkInput): Promise<DreamEvolutionFork>;
}

interface DreamTaskIdentity {
  id: string;
  run?: { agent_id?: unknown };
  judge_agent_id?: unknown;
}

const DREAM_BRANCH_TASK_ID = /(?:^|\/)dream-(\d{14}-[a-f0-9]{8})(?:$|[/@])/i;

export function parseDreamTaskIdFromWorkspaceName(value: string | null | undefined): string | null {
  const match = value?.trim().match(DREAM_BRANCH_TASK_ID);
  return match ? `DREAM-${match[1]}` : null;
}

function taskList(value: unknown): DreamTaskIdentity[] {
  if (Array.isArray(value)) return value.filter(isDreamTaskIdentity);
  if (value && typeof value === "object" && Array.isArray((value as { tasks?: unknown }).tasks)) {
    return (value as { tasks: unknown[] }).tasks.filter(isDreamTaskIdentity);
  }
  return [];
}

function isDreamTaskIdentity(value: unknown): value is DreamTaskIdentity {
  return Boolean(
    value &&
    typeof value === "object" &&
    typeof (value as { id?: unknown }).id === "string" &&
    (value as { id: string }).id.trim(),
  );
}

function findTaskForAgent(
  tasks: readonly DreamTaskIdentity[],
  agentId: string,
): DreamTaskIdentity | null {
  return (
    tasks.find(
      (task) =>
        String(task.run?.agent_id ?? "").trim() === agentId ||
        String(task.judge_agent_id ?? "").trim() === agentId,
    ) ?? null
  );
}

function readToolJson(result: unknown): unknown {
  if (!result || typeof result !== "object") {
    throw new Error("myAgents MCP 返回了无法识别的结果");
  }
  const record = result as {
    isError?: unknown;
    structuredContent?: unknown;
    content?: unknown;
  };
  if (record.isError === true) {
    const message = Array.isArray(record.content)
      ? record.content
          .map((item) =>
            item && typeof item === "object" && "text" in item
              ? String((item as { text?: unknown }).text ?? "")
              : "",
          )
          .filter(Boolean)
          .join("\n")
      : "";
    throw new Error(message || "myAgents MCP 工具调用失败");
  }
  if (record.structuredContent !== undefined) {
    return record.structuredContent;
  }
  if (!Array.isArray(record.content)) {
    throw new Error("myAgents MCP 结果缺少结构化内容");
  }
  const text = record.content
    .map((item) =>
      item &&
      typeof item === "object" &&
      "type" in item &&
      (item as { type: unknown }).type === "text"
        ? String((item as { text?: unknown }).text ?? "")
        : "",
    )
    .join("\n")
    .trim();
  if (!text) {
    throw new Error("myAgents MCP 返回内容为空");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("myAgents MCP 返回内容不是 JSON");
  }
}

function resolveDirectionRestartInput(input: DreamEvolutionForkInput): {
  direction: string;
  directionNodeId: string;
} {
  const direction = input.direction?.trim() ?? "";
  const directionNodeId = input.directionNodeId?.trim() ?? "";
  if (!directionNodeId) {
    throw new Error(
      input.progressId || input.nodeId
        ? "最新 myAgents dream_fork 已改为 directionNodeId，请更新客户端"
        : "分叉必须指定 directionNodeId",
    );
  }
  if (!direction) throw new Error("重启方向不能为空");
  return { direction, directionNodeId };
}

function normalizeDirectionRestartFork(payload: unknown): DreamEvolutionFork {
  if (!payload || typeof payload !== "object" || !("fork" in payload)) {
    throw new Error("myAgents MCP dream_fork 结果缺少 fork");
  }
  const rawFork = (payload as { fork?: unknown }).fork;
  if (!rawFork || typeof rawFork !== "object") {
    throw new Error("myAgents MCP dream_fork 返回的 fork 无效");
  }
  const fork = rawFork as Record<string, unknown>;
  const agentId = String(fork.agent_id ?? fork.new_agent_id ?? fork.old_agent_id ?? "");
  return DreamEvolutionForkSchema.parse({
    ...fork,
    old_agent_id: fork.old_agent_id ?? agentId,
    new_agent_id: fork.new_agent_id ?? agentId,
    ...(agentId ? { agent_id: agentId, agent_reused: fork.agent_reused ?? true } : {}),
  });
}

export class DreamEvolutionService implements DreamEvolutionReader {
  constructor(
    private readonly connect: DreamEvolutionMcpConnector,
    private readonly fallback?: DreamEvolutionFallback,
  ) {}

  async get(query: DreamEvolutionQuery): Promise<DreamEvolutionSnapshot> {
    let connection: DreamEvolutionMcpConnection | null = null;
    let taskId = parseDreamTaskIdFromWorkspaceName(query.workspaceName);
    try {
      connection = await this.connect();
      taskId ??= await this.findTaskIdForAgent(connection, query);
      return await this.readMcpEvolution(connection, taskId, query);
    } catch (mcpError) {
      if (!this.fallback || !taskId) throw mcpError;
      try {
        return await this.fallback(taskId, query);
      } catch (fallbackError) {
        throw new Error(
          `myAgents MCP 读取失败：${errorMessage(mcpError)}；myAgents HTTP 回退失败：${errorMessage(fallbackError)}`,
          { cause: fallbackError },
        );
      }
    } finally {
      await connection?.close().catch(() => undefined);
    }
  }

  async fork(
    query: DreamEvolutionQuery,
    input: DreamEvolutionForkInput,
  ): Promise<DreamEvolutionFork> {
    const { direction, directionNodeId } = resolveDirectionRestartInput(input);
    let connection: DreamEvolutionMcpConnection | null = null;
    let taskId = parseDreamTaskIdFromWorkspaceName(query.workspaceName);
    try {
      connection = await this.connect();
      taskId ??= await this.findTaskIdForAgent(connection, query);
      const result = await connection.callTool("dream_fork", {
        task_id: taskId,
        direction_node_id: directionNodeId,
        direction,
      });
      return normalizeDirectionRestartFork(readToolJson(result));
    } finally {
      await connection?.close().catch(() => undefined);
    }
  }

  async getDirection(query: DreamDirectionQuery): Promise<DreamDirectionSnapshot> {
    let connection: DreamEvolutionMcpConnection | null = null;
    let taskId = parseDreamTaskIdFromWorkspaceName(query.workspaceName);
    try {
      connection = await this.connect();
      taskId ??= await this.findTaskIdForAgent(connection, {
        ...query,
        includeHeartbeats: false,
      });
      const direction = DreamDirectionSnapshotSchema.parse(
        readToolJson(
          await connection.callTool("dream_direction_evolution", {
            task_id: taskId,
            page: query.page,
            page_size: query.pageSize,
            include_inferred: query.includeInferred,
          }),
        ),
      );
      return direction;
    } finally {
      await connection?.close().catch(() => undefined);
    }
  }

  private async findTaskIdForAgent(
    connection: DreamEvolutionMcpConnection,
    query: DreamEvolutionQuery,
  ): Promise<string> {
    const list = await connection.callTool("dream_list", {});
    const taskId = findTaskForAgent(taskList(readToolJson(list)), query.agentId)?.id;
    if (!taskId) {
      throw new Error("未找到与该会话关联的筑梦任务");
    }
    return taskId;
  }

  private async readMcpEvolution(
    connection: DreamEvolutionMcpConnection,
    taskId: string,
    query: DreamEvolutionQuery,
  ): Promise<DreamEvolutionSnapshot> {
    const evolution = await connection.callTool("dream_evolution", {
      task_id: taskId,
      page: query.page,
      page_size: query.pageSize,
      include_heartbeats: query.includeHeartbeats,
    });
    return DreamEvolutionSnapshotSchema.parse(readToolJson(evolution));
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function buildDreamEvolutionHttpUrl(
  baseUrl: string,
  taskId: string,
  query: Pick<DreamEvolutionQuery, "page" | "pageSize" | "includeHeartbeats">,
): string {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const url = new URL(`api/dream/${encodeURIComponent(taskId)}/evolution`, base);
  url.searchParams.set("include_heartbeats", String(query.includeHeartbeats));
  url.searchParams.set("page", String(query.page));
  url.searchParams.set("page_size", String(query.pageSize));
  return url.toString();
}

interface McpLaunchConfig {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
}

function parseStringArray(value: string | undefined): string[] | undefined {
  if (!value?.trim()) return undefined;
  const parsed = JSON.parse(value) as unknown;
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
    throw new Error("PASEO_MYAGENTS_MCP_ARGS 必须是字符串 JSON 数组");
  }
  return parsed;
}

function parseStringRecord(value: string | undefined): Record<string, string> | undefined {
  if (!value?.trim()) return undefined;
  const parsed = JSON.parse(value) as unknown;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    Object.values(parsed).some((item) => typeof item !== "string")
  ) {
    throw new Error("PASEO_MYAGENTS_MCP_ENV 必须是字符串 JSON 对象");
  }
  return parsed as Record<string, string>;
}

export function resolveDreamEvolutionMcpLaunch(
  env: NodeJS.ProcessEnv = process.env,
): McpLaunchConfig {
  const cwd = env.PASEO_MYAGENTS_MCP_CWD?.trim();
  const extraEnv = parseStringRecord(env.PASEO_MYAGENTS_MCP_ENV);
  return {
    command: env.PASEO_MYAGENTS_MCP_COMMAND?.trim() || "myagents-mcp",
    args: parseStringArray(env.PASEO_MYAGENTS_MCP_ARGS) ?? [],
    ...(cwd ? { cwd } : {}),
    ...(extraEnv ? { env: extraEnv } : {}),
  };
}

export function createDreamEvolutionService(
  env: NodeJS.ProcessEnv = process.env,
): DreamEvolutionService {
  const launch = resolveDreamEvolutionMcpLaunch(env);
  const webUrl = env.PASEO_MYAGENTS_WEB_URL?.trim() || "https://myagents.zxyz.app";
  return new DreamEvolutionService(
    async () => {
      const transport = new StdioClientTransport({
        command: launch.command,
        args: launch.args,
        ...(launch.cwd ? { cwd: launch.cwd } : {}),
        env: { ...env, ...launch.env } as Record<string, string>,
        stderr: "ignore",
      });
      const client = new Client(
        { name: "paseo-dream-evolution", version: "1.0.0" },
        { capabilities: {} },
      );
      await client.connect(transport);
      return {
        callTool: (name, args) => client.callTool({ name, arguments: args }),
        close: () => client.close(),
      };
    },
    async (taskId, query) => {
      const response = await fetch(buildDreamEvolutionHttpUrl(webUrl, taskId, query), {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).trim();
        throw new Error(
          `myAgents HTTP ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`,
        );
      }
      return DreamEvolutionSnapshotSchema.parse(await response.json());
    },
  );
}
