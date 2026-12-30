import { describe, expect, it } from "vitest";
import type { AdminSnapshot } from "./admin-data.js";
import { buildTitleMap, discoverRoles } from "./admin-data.js";

const emptySnapshot: AdminSnapshot = {
  agents: [],
  actors: [],
  usages: [],
  roles: [],
  deletedRoleNames: [],
  ownershipAudit: [],
  projects: [],
  workspaces: [],
};

describe("admin data discovery", () => {
  it("discovers unique actor roles from agents, actors, and workspaces", () => {
    const snapshot: AdminSnapshot = {
      ...emptySnapshot,
      agents: [
        {
          id: "agent-1",
          provider: "codex",
          cwd: "/repo",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          createdBy: { clientId: "client-1", clientName: " Ada " },
        },
      ],
      actors: [
        {
          agentId: "agent-1",
          clientMessageId: "message-1",
          actor: { clientId: "client-1", clientName: "Ada" },
          recordedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const roles = discoverRoles(snapshot);
    expect(roles.map((role) => role.name)).toEqual(["Ada"]);
    expect(roles[0]).toMatchObject({ role: "member", sortOrder: 0 });
  });

  it("does not reintroduce deleted roles and builds an empty title map for no agents", () => {
    expect(discoverRoles({ ...emptySnapshot, deletedRoleNames: ["Ada"] })).toEqual([]);
    expect(buildTitleMap(emptySnapshot)).toEqual([]);
  });
});
