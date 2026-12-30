import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { mountBrowserAutomationDaemonClientHandler } from "./handler";

const bridge = vi.hoisted(() => ({
  registerBrowserHost: vi.fn(),
  sendBrowserAutomationExecuteResponse: vi.fn(),
}));

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

afterAll(() => vi.unstubAllGlobals());

vi.mock("@/desktop/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/desktop/host")>();
  return { ...actual, getDesktopHost: () => null };
});
vi.mock("@/desktop/browser/proxy", () => ({
  installBrowserProxyRendererBridge: vi.fn(),
  prepareHostBrowserPartition: async () => ({
    ok: true,
    partition: "persist:memory",
    isRemoteHost: false,
  }),
  readHostBrowserRouting: () => ({ kind: "local" }),
}));
vi.mock("./focus-guard", () => ({ installBrowserFocusGuardBridge: vi.fn() }));

type Request = Extract<SessionOutboundMessage, { type: "browser.automation.execute.request" }>;
type Response = Extract<SessionInboundMessage, { type: "browser.automation.execute.response" }>;

function createMemoryDaemonClient() {
  const daemon = new DaemonClient({
    url: "ws://browser-automation-memory.test",
    clientId: "browser-automation-memory",
    reconnect: { enabled: false },
  });
  const responses: Response[] = [];
  let observer: ((message: SessionOutboundMessage) => void) | null = null;
  const observation: ReturnType<DaemonClient["registerBrowserHost"]> = {
    subscriptionId: "browser-host",
    ready: Promise.resolve({ requestId: "browser-host", subscriptionId: "browser-host" }),
    subscribe: (subscriptionObserver) => {
      observer = subscriptionObserver.update;
      return () => {
        observer = null;
      };
    },
    release: async () => {
      observer = null;
    },
  };
  vi.spyOn(daemon, "registerBrowserHost").mockImplementation(() => {
    bridge.registerBrowserHost();
    return observation;
  });
  vi.spyOn(daemon, "sendBrowserAutomationExecuteResponse").mockImplementation((response) => {
    responses.push(response);
    bridge.sendBrowserAutomationExecuteResponse(response);
  });
  return {
    daemon,
    responses,
    emit(nextRequest: Request) {
      observer?.(nextRequest);
    },
  };
}
afterEach(() => {
  bridge.registerBrowserHost.mockReset();
  bridge.sendBrowserAutomationExecuteResponse.mockReset();
});

function makeRequest(requestId: string): Request {
  return {
    type: "browser.automation.execute.request",
    requestId,
    workspaceId: "workspace-memory",
    command: { command: "list_tabs", args: {} },
  };
}

it("registers a daemon browser host and releases the observation on cleanup", async () => {
  const memory = createMemoryDaemonClient();
  const unmount = mountBrowserAutomationDaemonClientHandler(
    memory.daemon,
    {
      hostKind: "desktop app",
      label: "Memory host",
      instanceId: "memory-1",
      supportedCommands: ["list_tabs"],
    },
    { serverId: "server-memory" },
  );

  expect(bridge.registerBrowserHost).toHaveBeenCalledTimes(1);
  unmount();
  await Promise.resolve();
  expect(memory.responses).toEqual([]);
});

it("forwards a subscription request and removes its update listener after cleanup", async () => {
  const memory = createMemoryDaemonClient();
  const unmount = mountBrowserAutomationDaemonClientHandler(
    memory.daemon,
    {
      hostKind: "desktop app",
      label: "Memory host",
      instanceId: "memory-2",
      supportedCommands: ["list_tabs"],
    },
    { serverId: "server-memory" },
  );

  memory.emit(makeRequest("request-1"));
  await vi.waitFor(() => expect(memory.responses).toHaveLength(1));
  expect(memory.responses[0]?.payload).toEqual({
    requestId: "request-1",
    ok: false,
    error: {
      code: "browser_unsupported",
      message: "Browser automation is not available in this app runtime.",
      retryable: false,
    },
  });

  unmount();
  memory.emit(makeRequest("request-2"));
  await Promise.resolve();
  expect(memory.responses).toHaveLength(1);
});
