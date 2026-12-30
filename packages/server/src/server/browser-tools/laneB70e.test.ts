import { describe, expect, test } from "vitest";
import {
  BROWSER_AUTOMATION_COMMAND_NAMES,
  type BrowserAutomationCommandName,
  type BrowserAutomationExecuteRequest,
  type BrowserAutomationExecuteResponse,
} from "@getpaseo/protocol/browser-automation/rpc-schemas";
import { BrowserToolsBroker, type BrowserHostClient } from "./broker.js";
import { registerBrowserTools, type RegisterBrowserToolsOptions } from "./tools.js";
import type {
  PaseoToolConfig,
  PaseoToolExecutionContext,
  PaseoToolResult,
} from "../agent/tools/types.js";

const BROWSER_ID = "11111111-1111-4111-8111-111111111111";

class OfflineBrowserHost implements BrowserHostClient {
  readonly received: BrowserAutomationExecuteRequest[] = [];
  readonly hostKind = "offline fixture";
  readonly supportedCommands: readonly BrowserAutomationCommandName[];

  constructor(
    readonly id: string,
    supportedCommands: readonly BrowserAutomationCommandName[] = BROWSER_AUTOMATION_COMMAND_NAMES,
  ) {
    this.supportedCommands = supportedCommands;
  }

  sendBrowserAutomationRequest(request: BrowserAutomationExecuteRequest): void {
    this.received.push(request);
  }

  respond(
    broker: BrowserToolsBroker,
    payload: BrowserAutomationExecuteResponse["payload"],
  ): boolean {
    const request = this.received.at(-1);
    if (!request) throw new Error("No browser request was received");
    return broker.receiveResponse({
      type: "browser.automation.execute.response",
      payload: { ...payload, requestId: request.requestId },
    });
  }
}

describe("browser tools bridge lane B70e", () => {
  test("routes a browser request, remembers affinity, and cleans pending work on disconnect", async () => {
    const broker = new BrowserToolsBroker({ defaultTimeoutMs: 50, createRequestId: () => "req-1" });
    const host = new OfflineBrowserHost("host-1");
    broker.registerClient(host);

    const resultPromise = broker.execute({
      agentId: "agent-1",
      cwd: "/workspace",
      workspaceId: "workspace-1",
      command: { command: "snapshot", args: { browserId: BROWSER_ID } },
    });
    expect(host.received).toHaveLength(1);
    expect(host.received[0]).toMatchObject({
      requestId: "req-1",
      agentId: "agent-1",
      workspaceId: "workspace-1",
      command: { command: "snapshot", args: { browserId: BROWSER_ID } },
    });
    expect(
      host.respond(broker, {
        requestId: "req-1",
        ok: true,
        result: {
          command: "snapshot",
          browserId: BROWSER_ID,
          workspaceId: "workspace-1",
          url: "http://offline.test",
          title: "Offline",
          format: "aria-yaml",
          snapshot: "- document Offline",
          truncated: false,
          stats: { nodeCount: 1, refCount: 0, textLength: 16 },
        },
      }),
    ).toBe(true);
    await expect(resultPromise).resolves.toMatchObject({ ok: true, requestId: "req-1" });
    expect(broker.getPendingRequestCount()).toBe(0);

    const pending = broker.execute({
      command: { command: "snapshot", args: { browserId: BROWSER_ID } },
    });
    expect(broker.getPendingRequestCount()).toBe(1);
    const unregisterHost = broker.registerClient(host);
    unregisterHost();
    await expect(pending).resolves.toEqual({
      requestId: "req-1",
      ok: false,
      error: {
        code: "browser_no_host",
        message: "The browser automation host disconnected before responding.",
        retryable: true,
      },
    });
    expect(broker.getPendingRequestCount()).toBe(0);
  });

  test("returns deterministic unsupported and timeout failures without contacting another host", async () => {
    const broker = new BrowserToolsBroker({
      defaultTimeoutMs: 5,
      createRequestId: () => "req-unsupported",
    });
    const limited = new OfflineBrowserHost("limited", ["list_tabs"]);
    broker.registerClient(limited);

    await expect(
      broker.execute({ command: { command: "snapshot", args: { browserId: BROWSER_ID } } }),
    ).resolves.toEqual({
      requestId: "req-unsupported",
      ok: false,
      error: {
        code: "browser_unsupported",
        message: 'Browser automation command "snapshot" is not supported by the offline fixture.',
        retryable: false,
      },
    });
    expect(limited.received).toEqual([]);

    const full = new OfflineBrowserHost("full");
    broker.registerClient(full);
    await expect(
      broker.execute({
        requestId: "req-timeout",
        timeoutMs: 1,
        command: { command: "new_tab", args: { url: "http://offline.test" } },
      }),
    ).resolves.toEqual({
      requestId: "req-timeout",
      ok: false,
      error: {
        code: "browser_timeout",
        message:
          "The browser host did not respond within 1ms. Try again or check the browser host.",
        retryable: true,
      },
    });
    expect(broker.getPendingRequestCount()).toBe(0);
  });

  test("bridges registered browser tools with caller workspace context and blocks missing context", async () => {
    interface RegisteredTool {
      config: PaseoToolConfig;
      handler: (input: unknown, context: PaseoToolExecutionContext) => Promise<PaseoToolResult>;
    }
    const tools = new Map<string, RegisteredTool>();
    const calls: Array<{ command: string; workspaceId?: string; agentId?: string }> = [];
    const broker: Pick<BrowserToolsBroker, "execute" | "listBrowserHosts"> = {
      listBrowserHosts: () => [],
      async execute(input) {
        calls.push({
          command: input.command.command,
          workspaceId: input.workspaceId,
          agentId: input.agentId,
        });
        return {
          requestId: input.requestId ?? "bridge-request",
          ok: true,
          result: {
            command: "list_tabs",
            tabs: [],
          },
        };
      },
    };
    const options: RegisterBrowserToolsOptions = {
      registerTool(name, config, handler) {
        tools.set(name, { config, handler });
      },
      broker,
      callerAgentId: "agent-bridge",
      resolveCallerAgent: () => ({
        id: "agent-bridge",
        cwd: "/workspace",
        workspaceId: "workspace-bridge",
      }),
    };
    registerBrowserTools(options);

    const listTabs = tools.get("browser_list_tabs");
    if (!listTabs) throw new Error("browser_list_tabs was not registered");
    await expect(listTabs.handler({}, {})).resolves.toMatchObject({
      content: [{ type: "text", text: expect.stringContaining("browser") }],
    });
    expect(calls).toEqual([
      { command: "list_tabs", workspaceId: "workspace-bridge", agentId: "agent-bridge" },
    ]);

    const missingContextTools = new Map<string, RegisteredTool>();
    registerBrowserTools({
      registerTool(name, config, handler) {
        missingContextTools.set(name, { config, handler });
      },
      broker,
      resolveCallerAgent: () => null,
    });
    const missingListTabs = missingContextTools.get("browser_list_tabs");
    if (!missingListTabs) throw new Error("missing-context browser_list_tabs was not registered");
    await expect(missingListTabs.handler({}, {})).resolves.toEqual({
      content: [
        {
          type: "text",
          text: "This browser tool needs a workspace. Start the agent from a Paseo workspace before calling browser_new_tab or browser_list_tabs.",
        },
      ],
      structuredContent: {
        ok: false,
        error: {
          code: "browser_denied",
          message:
            "This browser tool needs a workspace. Start the agent from a Paseo workspace before calling browser_new_tab or browser_list_tabs.",
          retryable: false,
        },
        context: {},
      },
    });
    expect(calls).toHaveLength(1);
  });
});
