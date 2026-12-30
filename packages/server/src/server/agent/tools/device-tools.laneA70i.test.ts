import { expect, test } from "vitest";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import pino from "pino";

import {
  createHostResolver,
  type HostOperations,
  type ToolHosts,
} from "../host-operations/index.js";
import type { ConnectedHosts } from "../../connected-hosts/index.js";
import type { LocalJobSnapshot } from "@getpaseo/protocol/messages";
import { registerDeviceTools } from "./device-tools.js";
import type { PaseoToolExecutionContext, PaseoToolResult } from "./types.js";

type DeviceRow = Awaited<ReturnType<ConnectedHosts["sharedDevices"]>>[number];

const JOB_STARTED_AT = "2026-12-28T00:00:00.000Z";
const JOB_FINISHED_AT = "2026-12-28T00:00:01.000Z";

function jobSnapshot(input: {
  status: LocalJobSnapshot["status"];
  scope?: "system";
  workspaceId: string;
  command: string;
  args: string[];
  outputTail: string[];
  error: string | null;
}): LocalJobSnapshot {
  return {
    jobId: "job-1",
    ...(input.scope ? { scope: input.scope } : {}),
    workspaceId: input.workspaceId,
    command: input.command,
    args: input.args,
    status: input.status,
    startedAt: JOB_STARTED_AT,
    finishedAt: input.status === "running" ? null : JOB_FINISHED_AT,
    exitCode: input.status === "succeeded" ? 0 : null,
    signal: null,
    outputTail: input.outputTail,
    error: input.error,
  };
}

const rows: DeviceRow[] = [
  {
    registrationId: "remote-1",
    serverId: "srv-remote",
    name: "Build host",
    remark: "CI box",
    status: "online",
    enabled: true,
    online: true,
    allowed: true,
    sameUserOnly: false,
    permissions: ["workspace.read", "workspace.write", "daemon.read"],
    localJobs: true,
  },
];

function createOperations(): HostOperations {
  return {
    createAgent: async () => ({ content: [] }),
    createWorkspace: async () => ({ content: [] }),
    listWorkspaces: async () => ({ content: [] }),
    inspectWorkspace: async () => ({ content: [] }),
    updateWorkspace: async () => ({ content: [] }),
    sendPrompt: async () => ({ content: [] }),
    getStatus: async () => ({ content: [] }),
    getActivity: async () => ({ content: [] }),
    listAgents: async () => ({ content: [] }),
    inspectLocalRuntime: async () => ({ content: [] }),
    startLocalJob: async () => ({ content: [] }),
    getLocalJob: async () => ({ content: [] }),
    cancelLocalJob: async () => ({ content: [] }),
    waitLocalJob: async () => ({ content: [] }),
  };
}

function createClient(waitFailure: boolean): DaemonClient {
  const client = new DaemonClient({
    url: "ws://offline-device-fixture.invalid/ws",
    clientId: "lane-a70i-client",
  });
  const serverInfo = {
    status: "server_info",
    hostname: "lane-a70i-remote",
    version: "0.0.0-lane-a70i",
    serverId: "srv-remote",
    features: { localJobs: true, localSystemJobs: true },
    permissions: ["daemon.read"],
  } satisfies NonNullable<ReturnType<DaemonClient["getLastServerInfoMessage"]>>;
  client.getLastServerInfoMessage = () => serverInfo;
  const capabilities: ["local.jobs"] = ["local.jobs"];
  client.inspectLocalRuntime = async () => ({
    platform: "linux",
    arch: "x64",
    capabilities,
    workspaces: [{ workspaceId: "workspace-1", cwd: "/workspace/project", title: "Project" }],
  });
  client.startLocalJob = async () =>
    waitFailure
      ? jobSnapshot({
          status: "running",
          scope: "system",
          workspaceId: "system",
          command: "make",
          args: [],
          outputTail: [],
          error: null,
        })
      : jobSnapshot({
          status: "succeeded",
          workspaceId: "workspace-1",
          command: "echo",
          args: [],
          outputTail: ["done"],
          error: null,
        });
  client.waitLocalJob = async () =>
    waitFailure
      ? { job: null, error: "remote wait disconnected" }
      : {
          job: jobSnapshot({
            status: "succeeded",
            workspaceId: "workspace-1",
            command: "echo",
            args: [],
            outputTail: ["done"],
            error: null,
          }),
          error: null,
        };
  client.getLocalJob = async () => ({
    job: jobSnapshot({
      status: "succeeded",
      scope: "system",
      workspaceId: "system",
      command: "echo",
      args: ["done"],
      outputTail: ["done"],
      error: null,
    }),
    error: null,
  });
  return client;
}

function register(
  waitFailure = false,
): Map<
  string,
  { handler: (input: unknown, context: PaseoToolExecutionContext) => Promise<PaseoToolResult> }
> {
  const client = createClient(waitFailure);
  const operations = createOperations();
  const hosts: ToolHosts = {
    directory: async () => ({ self: { serverId: "srv-local", label: "Local" }, hosts: [] }),
    sharedDevices: async () => rows,
    use: async () => {
      throw new Error("device tools must use the typed resolver fixture");
    },
  };
  const baseResolver = createHostResolver({
    serverId: "srv-local",
    local: operations,
    hosts: () => hosts,
    caller: () => null,
    callerPolicy: { assertMutableLabels() {} },
  });
  const resolver: ReturnType<typeof createHostResolver> = {
    directory: baseResolver.directory,
    use: async (_serverId, action) => action(operations, client),
  };
  const definitions = new Map<
    string,
    { handler: (input: unknown, context: PaseoToolExecutionContext) => Promise<PaseoToolResult> }
  >();
  registerDeviceTools({
    registerTool: (name, _config, handler) => definitions.set(name, { handler }),
    hosts: () => hosts,
    resolver,
    enabled: (name) =>
      [
        "list_hosts",
        "inspect_local_runtime",
        "start_local_job",
        "get_local_job",
        "wait_local_job",
        "create_agent",
        "list_providers",
        "list_models",
        "device_exec",
        "device_delegate",
      ].includes(name),
    actor: () => ({ clientName: "Alice", originServerId: null }),
    notify: async () => false,
    logger: pino({ level: "silent" }),
  });
  return definitions;
}

test("device_exec resolves a workspace target and returns the completed job", async () => {
  const execute = register().get("device_exec")?.handler;
  if (!execute) throw new Error("device_exec was not registered");

  await expect(
    execute(
      { device: "Build host", project: "Project", command: "echo", args: ["done"], waitMs: 1000 },
      {},
    ),
  ).resolves.toEqual({
    content: [],
    structuredContent: {
      jobId: "job-1",
      status: "succeeded",
      workspaceId: "workspace-1",
      command: "echo",
      args: [],
      startedAt: JOB_STARTED_AT,
      finishedAt: JOB_FINISHED_AT,
      exitCode: 0,
      signal: null,
      outputTail: ["done"],
      error: null,
      serverId: "srv-remote",
    },
  });
});

test("device_exec turns a wait failure into a retry-safe response", async () => {
  const execute = register(true).get("device_exec")?.handler;
  if (!execute) throw new Error("device_exec was not registered");

  await expect(
    execute({ device: "srv-remote", scope: "system", command: "make", waitMs: 1000 }, {}),
  ).resolves.toEqual({
    content: [],
    structuredContent: {
      jobId: "job-1",
      status: "running",
      scope: "system",
      workspaceId: null,
      command: "make",
      args: [],
      startedAt: JOB_STARTED_AT,
      finishedAt: null,
      exitCode: null,
      signal: null,
      outputTail: [],
      error: null,
      waitError: "remote wait disconnected",
      next: "Use device_job_status with this jobId. Do not resubmit.",
      serverId: "srv-remote",
    },
  });
});

test("device_job_status reports a system job with a null workspace and validates wait bounds", async () => {
  const status = register().get("device_job_status")?.handler;
  if (!status) throw new Error("device_job_status was not registered");

  await expect(status({ device: "CI box", jobId: "job-1", waitMs: 0 }, {})).resolves.toEqual({
    content: [],
    structuredContent: {
      jobId: "job-1",
      status: "succeeded",
      scope: "system",
      workspaceId: null,
      command: "echo",
      args: ["done"],
      startedAt: JOB_STARTED_AT,
      finishedAt: JOB_FINISHED_AT,
      exitCode: 0,
      signal: null,
      outputTail: ["done"],
      error: null,
      serverId: "srv-remote",
    },
  });
});
