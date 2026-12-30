import { Command } from "commander";
import { describe, expect, it, vi } from "vitest";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { createAllowCommand } from "./allow.js";
import { createDenyCommand } from "./deny.js";

const daemonTarget = { kind: "endpoint" as const, host: "permit.test:6767" };
const agentId = "11111111-1111-4111-8111-111111111111";
const permission: AgentPermissionRequest = {
  id: "permission-1",
  provider: "codex",
  name: "shell",
  kind: "tool",
};

function client() {
  return {
    fetchAgent: vi.fn(async () => ({ agent: { id: agentId, pendingPermissions: [permission] } })),
    respondToPermissionAndWait: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
  };
}

describe("permit command error recovery", () => {
  it("allows one pending permission with parsed updated input and closes the client", async () => {
    const daemon = client();
    const result = await createAllowCommand(async () => daemon)(
      agentId,
      permission.id,
      { daemonTarget, input: '{"approved":true}' },
      new Command("test"),
    );

    expect(daemon.respondToPermissionAndWait).toHaveBeenCalledWith(agentId, permission.id, {
      behavior: "allow",
      updatedInput: { approved: true },
    });
    expect(result.data).toEqual([
      {
        requestId: permission.id,
        agentId,
        agentShortId: agentId.slice(0, 7),
        name: "shell",
        result: "allowed",
      },
    ]);
    expect(daemon.close).toHaveBeenCalledOnce();
  });

  it("rejects invalid JSON before connecting to the daemon", async () => {
    const connect = vi.fn();

    await expect(
      createAllowCommand(connect)(
        agentId,
        permission.id,
        { daemonTarget, input: "{" },
        new Command("test"),
      ),
    ).rejects.toMatchObject({ code: "INVALID_JSON" });
    expect(connect).not.toHaveBeenCalled();
  });

  it("returns an actionable unconfirmed error and still closes after daemon rejection", async () => {
    const daemon = client();
    daemon.respondToPermissionAndWait.mockRejectedValue(new Error("permission expired"));

    await expect(
      createDenyCommand(async () => daemon)(
        agentId,
        permission.id,
        { daemonTarget },
        new Command("test"),
      ),
    ).rejects.toMatchObject({
      code: "PERMISSION_RESPONSE_UNCONFIRMED",
      message: "Permission response unconfirmed for request permission-1: permission expired",
    });
    expect(daemon.close).toHaveBeenCalledOnce();
  });
});
