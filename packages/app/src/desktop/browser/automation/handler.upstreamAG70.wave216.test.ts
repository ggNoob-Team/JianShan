import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { getDesktopBrowserHostRegistration, mountBrowserAutomationHandler } from "./handler";

const desktopBrowser = vi.hoisted(() => ({
  browserHostLabel: "Memory Electron",
  browserHostInstanceId: "memory-electron-1",
  executeAutomationCommand: vi.fn(),
}));

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  vi.stubGlobal("indexedDB", indexedDB);
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

vi.mock("@/desktop/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/desktop/host")>();
  return {
    ...actual,
    getDesktopHost: () => ({
      browser: desktopBrowser,
      browserHostLabel: desktopBrowser.browserHostLabel,
      browserHostInstanceId: desktopBrowser.browserHostInstanceId,
    }),
  };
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

type BrowserAutomationRequest = Extract<
  SessionOutboundMessage,
  { type: "browser.automation.execute.request" }
>;
type BrowserAutomationResponse = Extract<
  SessionInboundMessage,
  { type: "browser.automation.execute.response" }
>;

class MemoryAutomationClient {
  private handler: ((request: BrowserAutomationRequest) => void) | null = null;
  readonly responses: BrowserAutomationResponse[] = [];

  on(
    type: "browser.automation.execute.request",
    handler: (request: BrowserAutomationRequest) => void,
  ): () => void {
    expect(type).toBe("browser.automation.execute.request");
    this.handler = handler;
    return () => {
      if (this.handler === handler) this.handler = null;
    };
  }

  sendBrowserAutomationExecuteResponse(response: BrowserAutomationResponse): void {
    this.responses.push(response);
  }

  receive(request: BrowserAutomationRequest): void {
    this.handler?.(request);
  }
}

function listTabsRequest(requestId: string): BrowserAutomationRequest {
  return {
    type: "browser.automation.execute.request",
    requestId,
    agentId: "agent-memory",
    workspaceId: "workspace-memory",
    command: { command: "list_tabs", args: {} },
  };
}

afterEach(() => {
  desktopBrowser.executeAutomationCommand.mockReset();
});

it("reports a desktop host registration from the in-memory Electron bridge", () => {
  const registration = getDesktopBrowserHostRegistration();

  expect(registration).toEqual({
    hostKind: "desktop app",
    label: "Memory Electron",
    instanceId: "memory-electron-1",
    supportedCommands: expect.arrayContaining(["list_tabs", "new_tab", "close_tab", "resize"]),
  });
});

it("dispatches to the bridge and stops dispatching after unmount cleanup", async () => {
  desktopBrowser.executeAutomationCommand.mockImplementation(
    async (request: BrowserAutomationRequest) => ({
      requestId: request.requestId,
      ok: true,
      result: { command: "list_tabs", tabs: [] },
    }),
  );
  const client = new MemoryAutomationClient();
  const unmount = mountBrowserAutomationHandler({
    client,
    serverId: "server-memory",
    getHost: () => ({ browser: desktopBrowser }),
  });

  client.receive(listTabsRequest("request-1"));
  await vi.waitFor(() => expect(client.responses).toHaveLength(1));
  expect(desktopBrowser.executeAutomationCommand).toHaveBeenCalledTimes(1);
  expect(client.responses[0]?.payload).toEqual({
    requestId: "request-1",
    ok: true,
    result: { command: "list_tabs", tabs: [] },
  });

  unmount();
  client.receive(listTabsRequest("request-2"));
  await Promise.resolve();
  expect(desktopBrowser.executeAutomationCommand).toHaveBeenCalledTimes(1);
  expect(client.responses).toHaveLength(1);
});
