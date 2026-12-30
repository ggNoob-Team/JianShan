import { describe, expect, it } from "vitest";
import {
  isHostRuntimeConnected,
  isHostRuntimeDirectoryLoading,
  type HostRuntimeSnapshot,
} from "./host-runtime";

function snapshot(patch: Partial<HostRuntimeSnapshot> = {}): HostRuntimeSnapshot {
  return {
    serverId: "server-1",
    activeConnectionId: null,
    activeConnection: null,
    connectionStatus: "idle",
    client: null,
    lastError: null,
    lastOnlineAt: null,
    agentDirectoryStatus: "idle",
    agentDirectoryError: null,
    hasEverLoadedAgentDirectory: false,
    hasEverSettledConnection: false,
    probeByConnectionId: new Map(),
    clientGeneration: 0,
    connectionEpoch: 0,
    ...patch,
  };
}

describe("host runtime state flows", () => {
  it("only reports a connected runtime after the online transition", () => {
    expect(isHostRuntimeConnected(snapshot())).toBe(false);
    expect(isHostRuntimeConnected(snapshot({ connectionStatus: "connecting" }))).toBe(false);
    expect(isHostRuntimeConnected(snapshot({ connectionStatus: "offline" }))).toBe(false);
    expect(isHostRuntimeConnected(snapshot({ connectionStatus: "error" }))).toBe(false);
    expect(isHostRuntimeConnected(snapshot({ connectionStatus: "online" }))).toBe(true);
    expect(isHostRuntimeConnected(null)).toBe(false);
  });

  it("keeps directory loading visible from connection start through first sync", () => {
    expect(isHostRuntimeDirectoryLoading(null)).toBe(true);
    expect(
      isHostRuntimeDirectoryLoading(
        snapshot({ connectionStatus: "connecting", hasEverLoadedAgentDirectory: false }),
      ),
    ).toBe(true);
    expect(
      isHostRuntimeDirectoryLoading(
        snapshot({ connectionStatus: "online", hasEverLoadedAgentDirectory: false }),
      ),
    ).toBe(true);
    expect(
      isHostRuntimeDirectoryLoading(
        snapshot({ connectionStatus: "online", agentDirectoryStatus: "initial_loading" }),
      ),
    ).toBe(true);
  });

  it("stops initial loading after the first directory success even when the connection remains online", () => {
    expect(
      isHostRuntimeDirectoryLoading(
        snapshot({
          connectionStatus: "online",
          agentDirectoryStatus: "ready",
          hasEverLoadedAgentDirectory: true,
        }),
      ),
    ).toBe(false);
    expect(
      isHostRuntimeDirectoryLoading(
        snapshot({
          connectionStatus: "online",
          agentDirectoryStatus: "error_after_ready",
          hasEverLoadedAgentDirectory: true,
        }),
      ),
    ).toBe(false);
  });

  it("re-enters loading during a reconnecting directory refresh without losing the ready baseline", () => {
    const ready = snapshot({
      connectionStatus: "online",
      agentDirectoryStatus: "ready",
      hasEverLoadedAgentDirectory: true,
    });
    expect(isHostRuntimeDirectoryLoading(ready)).toBe(false);
    expect(
      isHostRuntimeDirectoryLoading({
        ...ready,
        connectionStatus: "connecting",
        agentDirectoryStatus: "revalidating",
      }),
    ).toBe(true);
    expect(
      isHostRuntimeDirectoryLoading({
        ...ready,
        connectionStatus: "online",
        agentDirectoryStatus: "revalidating",
      }),
    ).toBe(true);
  });
});
