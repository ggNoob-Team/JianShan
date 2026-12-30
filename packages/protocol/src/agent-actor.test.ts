import { describe, expect, it } from "vitest";
import {
  AgentActorSchema,
  ClientNameSchema,
  DEFAULT_PAIRING_ROLE,
  PairingRoleSchema,
  isDreamWorkspaceName,
  normalizeClientName,
  resolvePairingRole,
} from "./agent-actor.js";

describe("agent actor helpers and schemas", () => {
  it.each([
    ["dream/task-1", true],
    ["  dream/task-1  ", true],
    ["dream/", true],
    ["Dream/task-1", false],
    ["workspace/dream/task-1", false],
    ["", false],
    [null, false],
    [undefined, false],
  ])("identifies dream workspace name %j as %s", (value, expected) => {
    expect(isDreamWorkspaceName(value)).toBe(expected);
  });

  it("normalizes client names while preserving empty values as undefined", () => {
    expect(normalizeClientName("  Alice's laptop  ")).toBe("Alice's laptop");
    expect(normalizeClientName("\t\n")).toBeUndefined();
    expect(normalizeClientName(null)).toBeUndefined();
    expect(normalizeClientName(undefined)).toBeUndefined();
  });

  it("uses member as the pairing-role default and preserves explicit roles", () => {
    expect(DEFAULT_PAIRING_ROLE).toBe("member");
    expect(resolvePairingRole(null)).toBe("member");
    expect(resolvePairingRole(undefined)).toBe("member");
    expect(resolvePairingRole("admin")).toBe("admin");
    expect(resolvePairingRole("member")).toBe("member");
  });

  it("trims valid client names and enforces actor field constraints", () => {
    expect(ClientNameSchema.parse("  Phone  ")).toBe("Phone");
    expect(PairingRoleSchema.parse("admin")).toBe("admin");
    expect(
      AgentActorSchema.parse({
        clientId: "client-1",
        clientName: "  Phone  ",
        originServerId: "server-1",
        virtual: true,
      }),
    ).toEqual({
      clientId: "client-1",
      clientName: "Phone",
      originServerId: "server-1",
      virtual: true,
    });
  });

  it("rejects blank, oversized, and unknown actor values", () => {
    expect(ClientNameSchema.safeParse("   ").success).toBe(false);
    expect(ClientNameSchema.safeParse("x".repeat(121)).success).toBe(false);
    expect(PairingRoleSchema.safeParse("owner").success).toBe(false);
    expect(AgentActorSchema.safeParse({ clientId: "" }).success).toBe(false);
    expect(
      AgentActorSchema.safeParse({ clientId: "client-1", originServerId: "x".repeat(257) }).success,
    ).toBe(false);
  });
});
