import { afterEach, describe, expect, test, vi } from "vitest";

interface MemoryClientLike {
  transport: unknown;
  instructions: string | undefined;
  tools: Array<{ name: string; description?: string; inputSchema: Record<string, unknown> }>;
  connect: ReturnType<typeof vi.fn>;
  listTools: ReturnType<typeof vi.fn>;
  getInstructions: ReturnType<typeof vi.fn>;
  callTool: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
}

const state = vi.hoisted(() => {
  const clients: MemoryClientLike[] = [];
  const queue: MemoryClientLike[] = [];
  class MemoryClient implements MemoryClientLike {
    transport: unknown = null;
    instructions = "memory instructions";
    tools = [{ name: "memory_tool", description: "Memory tool", inputSchema: {} }];
    connect = vi.fn(async (transport: unknown) => {
      this.transport = transport;
    });
    listTools = vi.fn(async () => ({ tools: this.tools }));
    getInstructions = vi.fn(() => this.instructions);
    callTool = vi.fn(async () => ({
      content: [{ type: "text", text: "memory result" }],
      structuredContent: { ok: true },
      isError: false,
    }));
    close = vi.fn(async () => undefined);

    constructor() {
      clients.push(this);
    }
  }
  function Client() {
    return queue.shift() ?? new MemoryClient();
  }
  class StreamableHTTPError extends Error {
    constructor(
      readonly code: number,
      message = `HTTP ${code}`,
    ) {
      super(message);
      this.name = "StreamableHTTPError";
    }
  }
  class StreamableHTTPClientTransport {
    terminateSession = vi.fn(async () => undefined);
    constructor(
      readonly url: URL,
      readonly options: unknown,
    ) {}
  }
  class StdioClientTransport {
    constructor(readonly options: unknown) {}
  }
  class SSEClientTransport {
    constructor(
      readonly url: URL,
      readonly options: unknown,
    ) {}
  }
  return {
    clients,
    queue,
    MemoryClient,
    Client,
    StreamableHTTPError,
    StreamableHTTPClientTransport,
    StdioClientTransport,
    SSEClientTransport,
  };
});

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({ Client: state.Client }));
vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  StreamableHTTPClientTransport: state.StreamableHTTPClientTransport,
  StreamableHTTPError: state.StreamableHTTPError,
}));
vi.mock("@modelcontextprotocol/sdk/client/stdio.js", () => ({
  StdioClientTransport: state.StdioClientTransport,
}));
vi.mock("@modelcontextprotocol/sdk/client/sse.js", () => ({
  SSEClientTransport: state.SSEClientTransport,
}));

import { connectMcpServer } from "./mcp-client-connection.js";

function input(
  config: { type: "http" | "sse" | "stdio"; url?: string } = { type: "http", url: "http://memory" },
) {
  return {
    config:
      config.type === "stdio"
        ? { type: "stdio" as const, command: "memory", args: [] }
        : { type: config.type, url: config.url ?? "http://memory", headers: {} },
    cwd: "/offline",
    env: { MEMORY: "1" },
    clientName: "memory-test",
  };
}

afterEach(() => {
  state.clients.length = 0;
  state.queue.length = 0;
});

describe("mcp-client-connection upstream AQ70 Wave242", () => {
  test("connects through an in-memory transport and exposes tools, instructions, and normalized results", async () => {
    const connection = await connectMcpServer(input());

    expect(connection.tools).toEqual([
      { name: "memory_tool", description: "Memory tool", inputSchema: {} },
    ]);
    expect(connection.instructions).toBe("memory instructions");
    await expect(connection.callTool("memory_tool", { value: 1 })).resolves.toEqual({
      content: [{ type: "text", text: "memory result" }],
      structuredContent: { ok: true },
      isError: false,
    });
    expect(state.clients[0]?.callTool).toHaveBeenCalledWith(
      { name: "memory_tool", arguments: { value: 1 } },
      undefined,
      { signal: undefined },
    );
    await connection.close();
    expect(state.clients[0]?.close).toHaveBeenCalledOnce();
  });

  test("reconnects once after an expired streamable HTTP session and closes the replacement", async () => {
    const first = new state.MemoryClient();
    const replacement = new state.MemoryClient();
    first.callTool.mockRejectedValueOnce(new state.StreamableHTTPError(404));
    state.queue.push(first, replacement);

    const connection = await connectMcpServer(input());
    await expect(connection.callTool("memory_tool", {})).resolves.toMatchObject({
      content: [{ text: "memory result" }],
    });
    expect(first.close).toHaveBeenCalledOnce();

    await connection.close();
    expect(first.close).toHaveBeenCalledOnce();
    expect(replacement.close).toHaveBeenCalledOnce();
  });

  test("fails connection setup after a client error and closes the failed client", async () => {
    const failed = new state.MemoryClient();
    failed.connect.mockRejectedValueOnce(new Error("synthetic handshake failure"));
    state.queue.push(failed);

    await expect(connectMcpServer(input())).rejects.toThrow("synthetic handshake failure");
    expect(failed.close).toHaveBeenCalledOnce();
  });

  test("rejects calls after close and does not reopen the memory client", async () => {
    const connection = await connectMcpServer(input({ type: "stdio" }));
    await connection.close();

    await expect(connection.callTool("memory_tool", {})).rejects.toThrow(
      "MCP tool memory_tool is unavailable after its connection closed",
    );
    expect(state.clients).toHaveLength(1);
  });
});
