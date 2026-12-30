import { expect, test, vi } from "vitest";

import type { McpClientConnection } from "../../../mcp-client-connection.js";
import { SessionMcp, openCodeMcpToolName } from "./session-mcp.js";

const connectMcpServer = vi.hoisted(() => vi.fn());

vi.mock("../../../mcp-client-connection.js", () => ({ connectMcpServer }));

function connection(
  tools: McpClientConnection["tools"],
  instructions?: string,
): McpClientConnection & {
  calls: Array<{ name: string; args: Record<string, unknown> }>;
  closes: number;
} {
  const state = {
    calls: [] as Array<{ name: string; args: Record<string, unknown> }>,
    closes: 0,
    closed: false,
  };
  return {
    tools,
    instructions,
    calls: state.calls,
    get closes() {
      return state.closes;
    },
    callTool: async (name, args) => {
      if (state.closed)
        throw new Error(`MCP tool ${name} is unavailable after its connection closed`);
      state.calls.push({ name, args });
      return { content: [{ type: "text", text: `${name}:${String(args.value)}` }] };
    },
    close: async () => {
      state.closed = true;
      state.closes += 1;
    },
  };
}

const input = {
  cwd: "/tmp/project",
  env: { PATH: "/offline" },
  servers: {
    "docs.main": { type: "stdio" as const, command: "docs-mcp", args: ["serve"] },
    secondary: { type: "stdio" as const, command: "secondary-mcp" },
  },
};

test("connects session-scoped MCP tools, normalizes names, maps identity, and executes calls", async () => {
  const docs = connection(
    [
      { name: "read docs", description: "Read documentation", inputSchema: { type: "object" } },
      { name: "search", description: undefined, inputSchema: { type: "object", properties: {} } },
    ],
    "  docs intro\n\nuse the index  ",
  );
  const secondary = connection([
    { name: "status/check", description: "Check status", inputSchema: { type: "object" } },
  ]);
  connectMcpServer.mockImplementation(async ({ config }) =>
    config.command === "docs-mcp" ? docs : secondary,
  );

  const session = await SessionMcp.connect(input);

  expect(openCodeMcpToolName("docs.main", "read docs")).toBe("docs_main_read_docs");
  expect(session.tools).toEqual([
    {
      name: "docs_main_read_docs",
      description: "Read documentation",
      inputSchema: { type: "object" },
    },
    { name: "docs_main_search", description: "", inputSchema: { type: "object", properties: {} } },
    {
      name: "secondary_status_check",
      description: "Check status",
      inputSchema: { type: "object" },
    },
  ]);
  expect(session.identify("docs_main_read_docs")).toEqual({
    server: "docs.main",
    tool: "read docs",
  });
  expect(session.identify("missing_tool")).toBeUndefined();
  expect(session.instructions).toBe(
    '<mcp_instructions>\n  <server name="docs.main">\n      docs intro\n    \n    use the index  \n  </server>\n</mcp_instructions>',
  );
  await expect(session.execute("docs_main_read_docs", { value: 7 })).resolves.toEqual({
    content: [{ type: "text", text: "read docs:7" }],
  });
  expect(docs.calls).toEqual([{ name: "read docs", args: { value: 7 } }]);
  await session.close();
  expect(docs.closes).toBe(1);
  expect(secondary.closes).toBe(1);
});

test("closes every successful connection when a later server exposes a duplicate effective tool name", async () => {
  const first = connection([
    { name: "read", description: "first", inputSchema: { type: "object" } },
  ]);
  const second = connection([
    { name: "read", description: "second", inputSchema: { type: "object" } },
  ]);
  connectMcpServer.mockImplementation(async ({ config }) =>
    config.command === "first" ? first : second,
  );

  await expect(
    SessionMcp.connect({
      ...input,
      servers: {
        "primary.": { type: "stdio", command: "first" },
        "primary!": { type: "stdio", command: "second" },
      },
    }),
  ).rejects.toThrow("OpenCode MCP tool name primary__read is provided by more than one server");
  expect(first.closes).toBe(1);
  expect(second.closes).toBe(1);
});

test("wraps a connection failure with the server name and restores the original cause", async () => {
  const cause = new Error("offline handshake failed");
  connectMcpServer.mockRejectedValue(cause);

  await expect(SessionMcp.connect(input)).rejects.toMatchObject({
    message: "OpenCode MCP server docs.main failed to connect: offline handshake failed",
    cause,
  });
});

test("does not leak a partially connected server when another server fails", async () => {
  const connected = connection([
    { name: "status", description: "Status", inputSchema: { type: "object" } },
  ]);
  connectMcpServer.mockImplementation(async ({ config }) => {
    if (config.command === "docs-mcp") return connected;
    throw new Error("secondary unavailable");
  });

  await expect(SessionMcp.connect(input)).rejects.toThrow(
    "OpenCode MCP server secondary failed to connect: secondary unavailable",
  );
  expect(connected.closes).toBe(1);
});

test("makes close idempotent and rejects execution after the session is closed", async () => {
  const server = connection([{ name: "run", description: "Run", inputSchema: { type: "object" } }]);
  connectMcpServer.mockResolvedValue(server);
  const session = await SessionMcp.connect({
    ...input,
    servers: { tools: { type: "stdio", command: "tools" } },
  });

  const first = session.close();
  const second = session.close();
  await Promise.all([first, second]);
  expect(server.closes).toBe(1);
  await expect(session.execute("tools_run", {})).rejects.toThrow(
    "MCP tool run is unavailable after its connection closed",
  );
});
