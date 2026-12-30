import { EventEmitter } from "node:events";

import { afterEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createServer: vi.fn(),
  nextListenError: null as Error | null,
  nextPort: 43123,
}));

vi.mock("node:http", () => ({ createServer: mocks.createServer }));

import {
  createAgentMcpBaseUrl,
  createLoopbackAgentEndpoint,
  createTerminalActivityUrl,
  isLoopbackRemoteAddress,
  resolvePrimaryLoopbackTarget,
} from "./loopback-agent-endpoint.js";

interface ServerAddress {
  address: string;
  family: string;
  port: number;
}

class MemoryHttpServer extends EventEmitter {
  readonly closeAllConnections = vi.fn();
  readonly close = vi.fn((callback: () => void) => {
    callback();
  });
  readonly listen = vi.fn((_port: number, _host: string) => {
    const error = mocks.nextListenError;
    mocks.nextListenError = null;
    queueMicrotask(() => {
      if (error) this.emit("error", error);
      else this.emit("listening");
    });
    return this;
  });
  readonly address = vi.fn<() => ServerAddress>(() => ({
    address: "127.0.0.1",
    family: "IPv4",
    port: mocks.nextPort,
  }));
}

const servers: MemoryHttpServer[] = [];

function createEndpoint() {
  return createLoopbackAgentEndpoint({
    handleAgentMcpRequest: (_request, response) => response.status(200).json({ ok: true }),
    handleTerminalActivityRequest: (_request, response) => response.status(204).end(),
  });
}

function makeServer(): MemoryHttpServer {
  const server = new MemoryHttpServer();
  servers.push(server);
  mocks.createServer.mockReturnValueOnce(server);
  return server;
}

afterEach(() => {
  mocks.createServer.mockReset();
  mocks.nextListenError = null;
  servers.length = 0;
});

describe("loopback agent endpoint upstream AQ70 Wave229", () => {
  test("classifies loopback remote addresses and synthesizes primary endpoint URLs", () => {
    expect(isLoopbackRemoteAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackRemoteAddress("::1")).toBe(true);
    expect(isLoopbackRemoteAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackRemoteAddress("192.168.1.20")).toBe(false);
    expect(isLoopbackRemoteAddress(undefined)).toBe(false);

    const target = resolvePrimaryLoopbackTarget({ type: "tcp", host: "::", port: 6767 });
    expect(target).toEqual({ type: "tcp", host: "::1", port: 6767 });
    expect(createAgentMcpBaseUrl(target)).toBe("http://[::1]:6767/_internal/mcp/agents");
    expect(createTerminalActivityUrl(target)).toBe("http://[::1]:6767/api/terminal-activity");
  });

  test("starts a dedicated in-memory server for non-loopback listeners and releases it idempotently", async () => {
    const server = makeServer();
    const endpoint = createEndpoint();

    await expect(endpoint.start({ type: "socket", path: "/offline/paseo.sock" })).resolves.toEqual({
      target: { type: "tcp", host: "127.0.0.1", port: mocks.nextPort },
      dedicated: true,
    });
    expect(endpoint.getTarget()).toEqual({ type: "tcp", host: "127.0.0.1", port: mocks.nextPort });
    expect(endpoint.getMcpBaseUrl()).toBe(
      `http://127.0.0.1:${mocks.nextPort}/_internal/mcp/agents`,
    );
    expect(endpoint.getTerminalActivityUrl()).toBe(
      `http://127.0.0.1:${mocks.nextPort}/api/terminal-activity`,
    );

    await endpoint.stop();
    await endpoint.stop();
    expect(server.closeAllConnections).toHaveBeenCalledOnce();
    expect(server.close).toHaveBeenCalledOnce();
    expect(endpoint.getTarget()).toBeNull();
    expect(endpoint.getMcpBaseUrl()).toBeNull();
  });

  test("stops the prior dedicated server before reusing a loopback primary target", async () => {
    const firstServer = makeServer();
    const endpoint = createEndpoint();
    await endpoint.start({ type: "pipe", path: "\\\\.\\pipe\\paseo" });

    expect(endpoint.getTarget()).toEqual({ type: "tcp", host: "127.0.0.1", port: mocks.nextPort });
    await expect(endpoint.start({ type: "tcp", host: "localhost", port: 6767 })).resolves.toEqual({
      target: { type: "tcp", host: "localhost", port: 6767 },
      dedicated: false,
    });
    expect(firstServer.closeAllConnections).toHaveBeenCalledOnce();
    expect(firstServer.close).toHaveBeenCalledOnce();
    expect(endpoint.getMcpBaseUrl()).toBe("http://localhost:6767/_internal/mcp/agents");
    await endpoint.stop();
  });

  test("rolls back a failed dedicated bind without exposing a target", async () => {
    const server = makeServer();
    mocks.nextListenError = new Error("synthetic bind failure");
    const endpoint = createEndpoint();

    await expect(endpoint.start({ type: "tcp", host: "10.0.0.4", port: 6767 })).rejects.toThrow(
      "synthetic bind failure",
    );
    expect(server.closeAllConnections).not.toHaveBeenCalled();
    expect(endpoint.getTarget()).toBeNull();
    expect(endpoint.getMcpBaseUrl()).toBeNull();
    await endpoint.stop();
  });
});
