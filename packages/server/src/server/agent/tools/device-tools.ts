import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  LocalJobSnapshotSchema,
  LocalRuntimeSnapshotSchema,
  type LocalRuntimeSnapshot,
  type LocalJobSnapshot,
} from "@getpaseo/protocol/messages";
import type { Logger } from "pino";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { ConnectedHosts } from "../../connected-hosts/index.js";
import type { createHostResolver, HostOperations, ToolHosts } from "../host-operations/index.js";
import type { PaseoToolConfig, PaseoToolExecutionContext, PaseoToolResult } from "./types.js";

import { HostSummarySchema } from "@getpaseo/protocol/hosts";
import { AgentStatusEnum, ProviderModeSchema } from "../mcp-shared.js";
import type { BuiltInToolName } from "./tool-metadata.js";

const deviceJobOutput = {
  ...LocalJobSnapshotSchema.shape,
  serverId: z.string(),
  workspaceId: z.string().nullable(),
  waitError: z.string().optional(),
  next: z.string().optional(),
};
const deviceOutputs = {
  device_list: {
    originServerId: z.string().nullable(),
    devices: z.array(
      z.object({
        serverId: z.string().nullable(),
        name: z.string().nullable(),
        remark: z.string().nullable(),
        status: HostSummarySchema.shape.status,
        online: z.boolean(),
        sameUserOnly: z.boolean(),
        controllable: z.boolean().nullable(),
        capabilities: z.object({
          executeCommand: z.boolean().nullable(),
          delegate: z.boolean().nullable(),
        }),
        reason: z.string().optional(),
      }),
    ),
  },
  device_info: {
    ...LocalRuntimeSnapshotSchema.shape,
    serverId: z.string(),
    systemJobs: z.boolean(),
    providers: z
      .array(
        z.object({
          provider: z.string(),
          models: z.array(z.object({ id: z.string(), isDefault: z.boolean() })),
        }),
      )
      .optional(),
  },
  device_exec: deviceJobOutput,
  device_job_status: deviceJobOutput,
  device_delegate: {
    serverId: z.string(),
    agentId: z.string(),
    provider: z.string(),
    subscribed: z.boolean(),
    status: AgentStatusEnum,
    cwd: z.string(),
    workspaceId: z.string().optional(),
    type: z.string(),
    currentModeId: z.string().nullable(),
    availableModes: z.array(ProviderModeSchema),
    detached: z.boolean(),
  },
} satisfies Partial<Record<BuiltInToolName, z.ZodRawShape>>;

type DeviceToolName = keyof typeof deviceOutputs;

type Device = Awaited<ReturnType<ConnectedHosts["sharedDevices"]>>[number];
type Resolver = ReturnType<typeof createHostResolver>;
interface Registration {
  registrationId: string;
  clientName?: string;
}
interface DeviceTools {
  registerTool(
    name: DeviceToolName,
    config: PaseoToolConfig,
    handler: (input: unknown, context: PaseoToolExecutionContext) => Promise<PaseoToolResult>,
  ): void;
  hosts: () => ToolHosts;
  resolver: Resolver;
  enabled: (name: string) => boolean;
  actor: () => { clientName?: string; originServerId?: string | null };
  notify: (serverId: string, agentId: string, registrationId: string) => Promise<boolean>;
  logger: Logger;
  callerAgentId?: string;
}

class DeviceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly choices?: unknown,
  ) {
    super(message);
  }
}

const text = z.string().trim().min(1);
const device = text.describe(
  "Exact shared device name, remark or serverId from device_list. Never defaults to the calling computer.",
);
const workspace = {
  workspaceId: text.optional(),
  project: text
    .optional()
    .describe(
      "Exact remote workspace title, folder name or absolute path. Never use with system scope.",
    ),
};
const waitMs = z
  .number()
  .int()
  .min(0)
  .max(60000)
  .optional()
  .describe("How long to wait for output, not a process deadline. Zero returns immediately.");
type Workspace = LocalRuntimeSnapshot["workspaces"][number];

function chooseWorkspace(
  rows: Workspace[],
  input: { workspaceId?: string; project?: string },
): Workspace {
  const project = input.project?.toLowerCase();
  const matches = rows.filter((row) => {
    if (input.workspaceId && row.workspaceId !== input.workspaceId) return false;
    if (!project) return true;
    return [row.title, row.cwd, row.cwd.split(/[/\\]/).at(-1)].some(
      (value) => value?.trim().toLowerCase() === project,
    );
  });
  if (matches.length !== 1)
    throw new DeviceError(
      matches.length ? "workspace_ambiguous" : "workspace_not_found",
      "Select one existing target workspace by workspaceId. Use device_info to inspect the device.",
      matches.length ? matches : rows,
    );
  return matches[0]!;
}

interface ExecutionTarget {
  scope?: "system" | "workspace";
  workspaceId?: string;
  project?: string;
}

async function executionTarget(client: DaemonClient, input: ExecutionTarget) {
  const hasSelector = input.workspaceId !== undefined || input.project !== undefined;
  if (input.scope === "system") {
    if (hasSelector)
      throw new DeviceError("invalid_scope", "System scope cannot include workspaceId or project.");
    return { scope: "system" as const };
  }
  const { workspaces } = await client.inspectLocalRuntime();
  if (!hasSelector && !input.scope && workspaces.length === 0) return { scope: "system" as const };
  return { workspaceId: chooseWorkspace(workspaces, input).workspaceId };
}

function jobResult(job: LocalJobSnapshot) {
  return job.scope === "system" ? { ...job, workspaceId: null } : job;
}

function selectDevice(rows: Device[], query: string): Device & { serverId: string } {
  const key = query.toLowerCase();
  const exact = rows.filter((row) => row.serverId === query);
  const matches = exact.length
    ? exact
    : rows.filter((row) =>
        [row.name, row.remark].some((value) => value?.trim().toLowerCase() === key),
      );
  if (!matches.length)
    throw new DeviceError(
      "device_not_shared",
      "No matching shared device. Use device_list and check sharing on the target.",
    );
  if (new Set(matches.map((row) => row.serverId ?? row.registrationId)).size > 1)
    throw new DeviceError(
      "device_ambiguous",
      "Multiple devices match. Specify a serverId.",
      matches.map(({ name, serverId }) => ({ name, serverId })),
    );
  const allowed = matches.filter((row) => row.enabled && row.allowed);
  if (!allowed.length)
    throw new DeviceError(
      "permission_denied",
      "Device sharing is disabled or restricted to the sharing user.",
    );
  const row = allowed.find((entry) => entry.online);
  if (!row?.serverId)
    throw new DeviceError("device_offline", "The shared device is offline or still connecting.");
  return { ...row, serverId: row.serverId };
}

async function models(client: DaemonClient, cwd?: string, requested?: string) {
  // A cold cwd returns loading entries before the target finishes discovery.
  const deadline = Date.now() + 5000;
  let snapshot = await client.getProvidersSnapshot({ cwd });
  const pending = () =>
    snapshot.entries.some(
      (entry) =>
        entry.enabled &&
        entry.status === "loading" &&
        (!requested || requested.split("/")[0] === entry.provider),
    );
  while (pending() && Date.now() < deadline) {
    await delay(250);
    snapshot = await client.getProvidersSnapshot({ cwd });
  }
  if (cwd && pending())
    throw new DeviceError(
      "provider_loading",
      "Remote provider discovery is still in progress. Check device_info before retrying.",
    );
  return snapshot.entries
    .filter((entry) => entry.enabled && entry.status === "ready")
    .map((entry) => ({
      provider: entry.provider,
      models: (entry.models ?? [])
        .filter((model) => model.isSelectable !== false)
        .map((model) => ({ id: model.id, isDefault: model.isDefault === true })),
    }));
}

async function selectProvider(client: DaemonClient, cwd: string, requested?: string) {
  const providers = await models(client, cwd, requested);
  const defaultProvider = providers.length === 1 ? providers[0] : undefined;
  const selected = requested
    ? providers.find((row) => requested.split("/")[0] === row.provider)
    : defaultProvider;
  if (!selected)
    throw new DeviceError(
      "provider_required",
      "Select a ready provider/model on this device.",
      providers,
    );
  const candidates = selected.models.length
    ? selected.models
    : ((await client.listProviderModels(selected.provider, { cwd })).models ?? []).filter(
        (model) => model.isSelectable !== false,
      );
  const id = requested?.slice(selected.provider.length + 1);
  const model = id
    ? candidates.find((row) => row.id === id)
    : (candidates.find((row) => row.isDefault) ??
      (candidates.length === 1 ? candidates[0] : undefined));
  if (!model)
    throw new DeviceError(
      "model_required",
      "Choose an available model using provider/model.",
      candidates.map((row) => `${selected.provider}/${row.id}`),
    );
  return `${selected.provider}/${model.id}`;
}

async function readJob(
  client: DaemonClient,
  jobId: string,
  timeoutMs: number,
): Promise<LocalJobSnapshot> {
  const response = timeoutMs
    ? await client.waitLocalJob({ jobId, timeoutMs })
    : await client.getLocalJob(jobId);
  if (!response.job || response.error)
    throw new DeviceError("job_unavailable", response.error ?? "Job not found on this device.");
  return response.job;
}

function describe(row: Device, enabled: DeviceTools["enabled"]) {
  const accessible = row.enabled && row.allowed && row.online && !!row.serverId && row.localJobs;
  const readable = accessible && row.permissions?.includes("workspace.read");
  const writable = readable && row.permissions?.includes("workspace.write");
  const executeCommand = enabled("device_exec") && writable;
  const delegate =
    enabled("device_delegate") &&
    enabled("create_agent") &&
    writable &&
    row.permissions?.includes("daemon.read");
  return {
    serverId: row.serverId,
    name: row.name,
    remark: row.remark,
    status: row.status,
    online: row.online,
    sameUserOnly: row.sameUserOnly,
    controllable: (executeCommand || delegate) ?? null,
    capabilities: { executeCommand: executeCommand ?? null, delegate: delegate ?? null },
    ...(!row.allowed ? { reason: "permission_denied" } : {}),
  };
}

interface Target {
  client: DaemonClient;
  host: HostOperations;
  context: PaseoToolExecutionContext;
  pin: Registration;
  serverId: string;
}

export function registerDeviceTools(opts: DeviceTools) {
  const enabled = opts.enabled;
  if (!enabled("list_hosts")) return;
  const canInspect = enabled("inspect_local_runtime");
  const canDelegate =
    canInspect && enabled("create_agent") && enabled("list_providers") && enabled("list_models");
  const canTrack = enabled("get_local_job") && enabled("wait_local_job");
  const canExec = canInspect && enabled("start_local_job") && canTrack;
  function add<S extends z.ZodRawShape>(
    name: DeviceToolName,
    description: string,
    schema: S,
    run: (
      args: z.infer<z.ZodObject<S>>,
      rows: Device[],
      actor: ReturnType<DeviceTools["actor"]>,
      context: PaseoToolExecutionContext,
    ) => Promise<object>,
  ) {
    const inputSchema = z.object(schema).strict();
    opts.registerTool(
      name,
      { description, inputSchema, outputSchema: deviceOutputs[name] },
      async (input, context) => {
        const actor = opts.actor();
        const audit = opts.logger.child({
          tool: name,
          callerAgentId: opts.callerAgentId,
          clientName: actor.clientName,
        });
        try {
          const hosts = opts.hosts();
          if (!hosts.sharedDevices)
            throw new DeviceError(
              "unsupported_capability",
              "Shared device routing is unavailable on this host.",
            );
          const rows = await hosts.sharedDevices(actor.clientName);
          const data = await run(inputSchema.parse(input), rows, actor, context);
          audit.info(
            {
              serverId: "serverId" in data ? data.serverId : undefined,
              jobId: "jobId" in data ? data.jobId : undefined,
              agentId: "agentId" in data ? data.agentId : undefined,
            },
            "Device tool completed",
          );
          return { content: [], structuredContent: data };
        } catch (error) {
          const failure = {
            code:
              error instanceof Error && "code" in error ? error.code : "device_operation_failed",
            error: error instanceof Error ? error.message : String(error),
            ...(error instanceof DeviceError && error.choices ? { choices: error.choices } : {}),
            ...(error instanceof Error && "outcome" in error ? { outcome: error.outcome } : {}),
          };
          audit.warn({ code: failure.code }, "Device tool failed");
          return {
            isError: true,
            content: [{ type: "text", text: JSON.stringify(failure) }],
            structuredContent: failure,
          };
        }
      },
    );
  }
  add(
    "device_list",
    "Discover shared remote computers before using another device. Match the user's device name or remark, then use its serverId. Online alone does not imply permission. No SSH required.",
    { onlineOnly: z.boolean().optional(), controllableOnly: z.boolean().optional() },
    async (args, rows, actor) => {
      const unique = new Map<string, ReturnType<typeof describe>>();
      for (const row of rows) {
        const summary = describe(row, (name) => {
          if (name === "device_exec" && !canExec) return false;
          if (name === "device_delegate" && !canDelegate) return false;
          return enabled(name);
        });
        const key = row.serverId ?? row.registrationId;
        const previous = unique.get(key);
        if (!previous || (!previous.controllable && (summary.controllable || !previous.online)))
          unique.set(key, summary);
      }
      return {
        originServerId: actor.originServerId ?? null,
        devices: [...unique.values()].filter(
          (row) => (!args.onlineOnly || row.online) && (!args.controllableOnly || row.controllable),
        ),
      };
    },
  );

  function remote<S extends z.ZodRawShape>(
    name: DeviceToolName,
    description: string,
    schema: S,
    run: (args: z.infer<z.ZodObject<S>>, target: Target) => Promise<object>,
  ) {
    add(name, description, schema, async (args, rows, actor, context) => {
      const { device: query } = z.object({ device }).parse(args);
      const { serverId, registrationId } = selectDevice(rows, query);
      const pin = { registrationId, clientName: actor.clientName };
      return opts.resolver.use(
        serverId,
        async (host, client) => {
          if (!client) throw new DeviceError("device_not_shared", "A remote device is required.");
          const info = client.getLastServerInfoMessage();
          if (info?.serverId !== serverId)
            throw new DeviceError("server_id_mismatch", "Device identity changed.");
          if (!info.features?.localJobs)
            throw new DeviceError(
              "unsupported_capability",
              "Update the device daemon to support local jobs.",
            );
          context.signal?.throwIfAborted();
          const result = await run(args, { client, host, context, pin, serverId });
          return { ...result, serverId };
        },
        pin,
      );
    });
  }
  if (canInspect)
    remote(
      "device_info",
      "Inspect a shared computer's operating system, workspaces and available remote provider/model choices. Use before running a device-specific task.",
      { device },
      async (_args, { client }) => {
        const runtime = await client.inspectLocalRuntime();
        const providers =
          canDelegate && client.getLastServerInfoMessage()?.permissions?.includes("daemon.read")
            ? await models(client)
            : undefined;
        const systemJobs = client.getLastServerInfoMessage()?.features?.localSystemJobs === true;
        return { ...runtime, providers, systemJobs };
      },
    );
  if (canExec)
    remote(
      "device_exec",
      "Run one authorized executable on a shared computer. Use system scope for machine-level commands, workspace scope for project work. Returns merged outputTail or a jobId for device_job_status.",
      {
        device,
        ...workspace,
        scope: z
          .enum(["system", "workspace"])
          .optional()
          .describe(
            "System runs in a fresh temporary directory without elevation or a project. With no scope or selectors, an empty device uses system scope, otherwise one workspace must match.",
          ),
        command: text,
        args: z.array(z.string()).optional(),
        timeoutMs: z.number().int().positive().max(1800000).optional(),
        waitMs,
      },
      async (args, { client, context }) => {
        const selected = await executionTarget(client, args);
        context.signal?.throwIfAborted();
        const job = await client.startLocalJob({
          ...selected,
          command: args.command,
          args: args.args ?? [],
          timeoutMs: args.timeoutMs,
        });
        if (job.status !== "running" || args.waitMs === 0) return jobResult(job);
        try {
          return jobResult(await readJob(client, job.jobId, args.waitMs ?? 10000));
        } catch (error) {
          // Submission succeeded. A missing wait response must not induce a second launch.
          return {
            ...jobResult(job),
            waitError: error instanceof Error ? error.message : String(error),
            next: "Use device_job_status with this jobId. Do not resubmit.",
          };
        }
      },
    );
  if (canTrack)
    remote(
      "device_job_status",
      "Read or wait for an existing device_exec job on the same shared computer. Never re-runs the command.",
      { device, jobId: text, waitMs },
      async (args, { client }) => jobResult(await readJob(client, args.jobId, args.waitMs ?? 0)),
    );
  if (canDelegate)
    remote(
      "device_delegate",
      "Delegate an authorized natural-language task to a new agent on a shared remote computer. Discover choices via device_info. Pass the target provider or provider/model, not a local default. A durable subscription defaults on; use unsubscribe_agent to stop updates.",
      {
        device,
        ...workspace,
        task: text,
        title: text.max(60).optional(),
        provider: text.optional(),
        notifyOnFinish: z.boolean().optional(),
        idempotencyKey: text.optional(),
      },
      async (args, { client, host, context, serverId, pin }) => {
        const selected = chooseWorkspace((await client.inspectLocalRuntime()).workspaces, args);
        const provider = await selectProvider(client, selected.cwd, args.provider);
        context.signal?.throwIfAborted();
        const result = await host.createAgent(
          {
            workspaceId: selected.workspaceId,
            provider,
            title: args.title ?? args.task.slice(0, 60),
            initialPrompt: args.task,
            idempotencyKey: args.idempotencyKey,
          },
          context,
        );
        const child = z.object({ agentId: text }).passthrough().parse(result.structuredContent);
        const subscribed =
          args.notifyOnFinish !== false &&
          (await opts.notify(serverId, child.agentId, pin.registrationId));
        return { ...child, provider, subscribed };
      },
    );
}
