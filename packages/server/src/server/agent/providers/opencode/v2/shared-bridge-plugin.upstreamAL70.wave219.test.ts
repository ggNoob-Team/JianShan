import { afterEach, expect, test, vi } from "vitest";

interface SharedBridgePluginModule {
  isRefused(error: unknown): boolean;
  registerSharedBridge(context: Record<string, unknown>): Promise<() => Promise<void>>;
}

function isSharedBridgePluginModule(value: object): value is SharedBridgePluginModule {
  return (
    typeof Reflect.get(value, "isRefused") === "function" &&
    typeof Reflect.get(value, "registerSharedBridge") === "function"
  );
}

const loadedSharedBridgeModule: object = await import(
  new URL("./shared-bridge-plugin.mjs", import.meta.url).href
);
if (!isSharedBridgePluginModule(loadedSharedBridgeModule)) {
  throw new Error("shared bridge plugin exports are incomplete");
}
const { isRefused, registerSharedBridge } = loadedSharedBridgeModule;

interface ToolDefinition {
  name: string;
  description: string;
  input: Record<string, unknown>;
  options?: Record<string, unknown>;
  execute?: (input: unknown, call: Record<string, unknown>) => Promise<unknown>;
}

interface FetchCall {
  url: string;
  method: string;
  body: unknown;
  token: string | null;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function harness(
  respond: (call: FetchCall) => Promise<Response>,
  options: { permissions?: boolean } = {},
) {
  const added = new Map<string, ToolDefinition>();
  const disposed: string[][] = [];
  const hooks = new Map<string, (input: Record<string, unknown>) => Promise<void>>();
  const calls: FetchCall[] = [];
  const permissions: unknown[] = [];
  let rpc: Record<string, (input: Record<string, unknown>) => Promise<unknown>> = {};
  let refreshes = 0;
  const fetchMock = vi.fn(async (input: URL | RequestInfo, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call = {
      url: input.toString(),
      method: init?.method ?? "GET",
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      token: headers.get("Authorization"),
    } satisfies FetchCall;
    calls.push(call);
    return respond(call);
  });
  vi.stubGlobal("fetch", fetchMock);
  const context = {
    location: { directory: `memory://wave219-${Math.random()}` },
    ...(options.permissions
      ? { permission: { assert: async (input: unknown) => permissions.push(input) } }
      : {}),
    rpc: {
      register: async (
        _definition: unknown,
        handlers: Record<string, (input: Record<string, unknown>) => Promise<unknown>>,
      ) => {
        rpc = handlers;
        return { dispose: async () => {} };
      },
    },
    tool: {
      transform: async (
        apply: (editor: {
          get?: (name: string) => ToolDefinition | undefined;
          add: (item: ToolDefinition) => void;
        }) => void,
      ) => {
        const names: string[] = [];
        apply({
          get: (name) => added.get(name),
          add: (item) => {
            added.set(item.name, item);
            names.push(item.name);
          },
        });
        const registration = names.slice();
        disposed.push(registration);
        return { dispose: async () => names.forEach((name) => added.delete(name)) };
      },
    },
    session: {
      context: async () => [],
      get: async () => ({ parentID: "" }),
      hook: async (name: string, handler: (input: Record<string, unknown>) => Promise<void>) => {
        hooks.set(name, handler);
        return { dispose: async () => hooks.delete(name) };
      },
    },
    provider: { reload: async () => {} },
    model: { reload: async () => {} },
    agent: { reload: async () => {} },
    command: { reload: async () => {} },
    skill: { reload: async () => {} },
  };
  const dispose = await registerSharedBridge(context);
  return {
    added,
    calls,
    disposed,
    hooks,
    permissions,
    rpc,
    fetchMock,
    dispose,
    get refreshes() {
      return refreshes;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("binds a session, installs Paseo tools, and routes tool execution over the bridge", async () => {
  const bridge = await harness(async (call) => {
    if (call.url.includes("/_internal/opencode/tools?"))
      return jsonResponse({
        tools: [{ name: "read", description: "Read a file", inputSchema: { type: "object" } }],
      });
    if (call.url.includes("/sessions/one/tools/read"))
      return jsonResponse({ content: [{ type: "text", text: "file contents" }] });
    throw new Error(`unexpected ${call.url}`);
  });

  await expect(
    bridge.rpc.bind({ sessionID: "one", baseUrl: "http://bridge.test/", token: "secret" }),
  ).resolves.toEqual({
    features: { mcpTools: false },
  });
  expect(bridge.added.has("paseo_read")).toBe(true);
  const tool = bridge.added.get("paseo_read");
  if (!tool?.execute) throw new Error("Expected installed Paseo tool");
  await expect(tool.execute({ path: "src/a.ts" }, { sessionID: "one" })).resolves.toEqual({
    content: [{ type: "text", text: "file contents" }],
    metadata: { paseoTool: "read" },
  });
  expect(bridge.calls.at(-1)).toEqual({
    url: "http://bridge.test/_internal/opencode/sessions/one/tools/read",
    method: "POST",
    body: { path: "src/a.ts" },
    token: "Bearer secret",
  });
  await bridge.dispose();
});

test("filters context tools and injects MCP instructions for a bound child session", async () => {
  const bridge = await harness(async (call) => {
    if (call.url.includes("/_internal/opencode/tools?"))
      return jsonResponse({
        tools: [{ name: "read", description: "Read", inputSchema: { type: "object" } }],
      });
    if (call.url.includes("/sessions/parent/context?tools"))
      return jsonResponse({
        tools: ["read"],
        mcpTools: [],
        mcpInstructions: "<mcp_instructions>Use docs</mcp_instructions>",
      });
    if (call.url.includes("/sessions/parent/context")) return jsonResponse({ tools: ["read"] });
    return jsonResponse({});
  });
  await bridge.rpc.bind({ sessionID: "parent", baseUrl: "http://bridge.test", token: "token" });
  const contextInput = {
    sessionID: "parent",
    tools: { paseo_read: {}, paseo_write: {}, builtin: {} },
    system: [],
  };
  await bridge.hooks.get("context")!(contextInput);
  expect(contextInput.tools).toEqual({ paseo_read: {}, builtin: {} });
  expect(contextInput.system).toEqual([
    { type: "text", text: "<mcp_instructions>Use docs</mcp_instructions>" },
  ]);
  await bridge.dispose();
});

test("rejects a second bridge binding while the first bridge still owns the session", async () => {
  const bridge = await harness(async (call) => {
    if (call.url.includes("/_internal/opencode/tools?")) return jsonResponse({ tools: [] });
    if (call.url.includes("/sessions/one/context")) return jsonResponse({ tools: ["paseo_read"] });
    return jsonResponse({});
  });
  await bridge.rpc.bind({ sessionID: "one", baseUrl: "http://first", token: "first" });
  await expect(
    bridge.rpc.bind({ sessionID: "one", baseUrl: "http://second", token: "second" }),
  ).resolves.toEqual({
    error: "OpenCode session is already bound to another Paseo bridge",
  });
  await bridge.dispose();
});

test("allows a same-token rebind and makes unbind idempotently remove definitions", async () => {
  const bridge = await harness(async (call) => {
    if (call.url.includes("/_internal/opencode/tools?"))
      return jsonResponse({
        tools: [{ name: "echo", description: "Echo", inputSchema: { type: "object" } }],
      });
    return jsonResponse({});
  });
  await bridge.rpc.bind({ sessionID: "one", baseUrl: "http://bridge.test", token: "same" });
  expect(bridge.added.has("paseo_echo")).toBe(true);
  await bridge.rpc.bind({ sessionID: "one", baseUrl: "http://bridge.test", token: "same" });
  await expect(
    bridge.rpc.unbind({ sessionID: "one", baseUrl: "http://bridge.test", token: "same" }),
  ).resolves.toEqual({});
  await expect(
    bridge.rpc.unbind({ sessionID: "one", baseUrl: "http://bridge.test", token: "same" }),
  ).resolves.toEqual({});
  expect(bridge.added.has("paseo_echo")).toBe(false);
  await bridge.dispose();
});

test("enforces permission for MCP tools and restores native output when the session does not own it", async () => {
  const bridge = await harness(
    async (call) => {
      if (call.url.includes("/_internal/opencode/tools?"))
        return jsonResponse({ tools: [], mcpTools: [{ name: "search" }] });
      if (call.url.includes("/sessions/one/context?tools"))
        return jsonResponse({ mcpTools: [{ name: "search" }] });
      if (call.url.includes("/sessions/one/mcp-tools/search"))
        return jsonResponse({ content: [{ type: "text", text: "results" }] });
      return jsonResponse({});
    },
    { permissions: true },
  );
  await bridge.rpc.bind({ sessionID: "one", baseUrl: "http://bridge.test", token: "same" });
  const tool = bridge.added.get("search");
  if (!tool?.execute) throw new Error("Expected MCP tool");
  await expect(
    tool.execute(
      { query: "paseo" },
      { sessionID: "one", agent: "build", id: "call", messageID: "m" },
    ),
  ).resolves.toEqual({
    content: [{ type: "text", text: "results" }],
    metadata: { paseoMcpTool: "search" },
  });
  expect(bridge.permissions).toEqual([
    expect.objectContaining({ sessionID: "one", action: "search", resources: ["*"] }),
  ]);
  await bridge.dispose();
});

test("identifies refused bridge errors across runtime error shapes", () => {
  expect(isRefused({ code: "ECONNREFUSED" })).toBe(true);
  expect(isRefused({ cause: { code: "ConnectionRefused" } })).toBe(true);
  expect(isRefused({ code: "ETIMEDOUT" })).toBe(false);
  expect(isRefused(null)).toBe(false);
});
