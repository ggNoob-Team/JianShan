import { describe, expect, it } from "vitest";
import { createMcpServerModel } from "./model";
import { fakeStatus, fakeCredential } from "./test-fixtures";
import type { McpServerClient, McpServerObservation, McpServerConfigPatch } from "./model";
import type {
  DaemonPermission,
  McpServerStatus,
  TunnelProviderInfo,
} from "@getpaseo/protocol/messages";

class OfflineClient implements McpServerClient {
  getLastServerInfoMessage() {
    return { features: { mcpServer: true, mcpServerOAuth: true } };
  }
  observeMcpServerStatus(): McpServerObservation<{ status: ReturnType<typeof fakeStatus> }> {
    throw new Error("not connected");
  }
  observeMcpServerAccess(): McpServerObservation<{
    credentials: ReturnType<typeof fakeCredential>[];
  }> {
    throw new Error("not connected");
  }
  async configureMcpServer(_patch: McpServerConfigPatch): Promise<McpServerStatus> {
    throw new Error("configure should not run offline");
  }
  async listTunnelProviders(): Promise<{ providers: TunnelProviderInfo[] }> {
    return { providers: [] };
  }
  async createMcpServerToken(_input: {
    label: string;
    permissions: DaemonPermission[];
  }): Promise<{ credential: ReturnType<typeof fakeCredential>; token: string }> {
    throw new Error("token should not run offline");
  }
  async revokeMcpServerCredential() {
    return false;
  }
  async decideMcpServerApproval() {
    return undefined;
  }
  async createMcpServerApprovalCode() {
    return { code: "unused", expiresAt: "2026-01-01T00:00:00.000Z" };
  }
}

describe("MCP server model upstream V70", () => {
  it("exposes offline and unsupported host states without attempting network operations", async () => {
    let client: McpServerClient | null = null;
    const listeners = new Set<() => void>();
    const model = createMcpServerModel({
      getClient: () => client,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
    const stop = model.subscribe(() => undefined);
    expect(model.getSnapshot()).toEqual({ host: "offline" });
    client = new OfflineClient();
    listeners.forEach((listener) => listener());
    expect(model.getSnapshot()).toEqual({
      host: "online",
      signIn: true,
      status: { kind: "error", message: "not connected" },
      access: { kind: "error", message: "not connected" },
      prompt: null,
    });
    await expect(model.configure({ enabled: true })).rejects.toThrow(
      "configure should not run offline",
    );
    stop();
  });
});
