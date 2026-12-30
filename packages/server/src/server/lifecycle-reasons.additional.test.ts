import { describe, expect, it } from "vitest";
import {
  CLIENT_SHUTDOWN_RPC_REASON,
  DEFAULT_CLIENT_RESTART_RPC_REASON,
  normalizeClientRestartRpcReason,
} from "./lifecycle-reasons.js";

describe("lifecycle RPC reason helpers", () => {
  it("provides stable shutdown and restart constants", () => {
    expect(CLIENT_SHUTDOWN_RPC_REASON).toBe("client_shutdown_rpc");
    expect(DEFAULT_CLIENT_RESTART_RPC_REASON).toBe("client_restart_rpc");
  });

  it("trims an explicit restart reason and defaults blank values", () => {
    expect(normalizeClientRestartRpcReason("  reconnecting  ")).toBe("reconnecting");
    expect(normalizeClientRestartRpcReason("")).toBe(DEFAULT_CLIENT_RESTART_RPC_REASON);
    expect(normalizeClientRestartRpcReason(undefined)).toBe(DEFAULT_CLIENT_RESTART_RPC_REASON);
  });
});
