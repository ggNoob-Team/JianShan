import { afterEach, describe, expect, test } from "vitest";

import {
  ensureWorkspaceServicePortPlan,
  refreshWorkspaceServicePort,
  releaseWorkspaceServicePortPlan,
  requirePlannedWorkspaceServicePort,
} from "./workspace-service-port-registry.js";

const workspaceIds: string[] = [];

afterEach(() => {
  for (const workspaceId of workspaceIds.splice(0)) releaseWorkspaceServicePortPlan(workspaceId);
});

describe("workspace service port registry allocation boundaries", () => {
  test("reserves explicit ports before dynamic allocation and exposes only planned services", async () => {
    const workspaceId = "wave210-explicit-reservation-workspace";
    workspaceIds.push(workspaceId);
    const requests: Array<{ scriptName: string; reservedPorts: number[] }> = [];
    const candidates = [7300, 7301];

    const plan = await ensureWorkspaceServicePortPlan({
      workspaceId,
      services: [{ scriptName: "api", port: 7300 }, { scriptName: "web" }],
      allocatePort: async ({ scriptName, reservedPorts }) => {
        requests.push({ scriptName, reservedPorts: [...reservedPorts].sort((a, b) => a - b) });
        return candidates.shift()!;
      },
    });

    expect(Array.from(plan.entries())).toEqual([
      ["api", 7300],
      ["web", 7301],
    ]);
    expect(requests).toEqual([
      { scriptName: "web", reservedPorts: [7300] },
      { scriptName: "web", reservedPorts: [7300] },
    ]);
    expect(requirePlannedWorkspaceServicePort(plan, "api")).toBe(7300);
    expect(requirePlannedWorkspaceServicePort(plan, "web")).toBe(7301);
    expect(() => requirePlannedWorkspaceServicePort(plan, "worker")).toThrow(
      "Service 'worker' is missing from workspace service port plan",
    );
  });

  test("keeps dynamic ownership isolated, rejects foreign collisions, and releases for reuse", async () => {
    const firstWorkspace = "wave210-owner-a-workspace";
    const secondWorkspace = "wave210-owner-b-workspace";
    const reusedWorkspace = "wave210-owner-c-workspace";
    workspaceIds.push(firstWorkspace, secondWorkspace, reusedWorkspace);

    await ensureWorkspaceServicePortPlan({
      workspaceId: firstWorkspace,
      services: [{ scriptName: "api" }],
      allocatePort: async () => 7310,
    });

    const secondRequests: number[][] = [];
    const secondPlan = await ensureWorkspaceServicePortPlan({
      workspaceId: secondWorkspace,
      services: [{ scriptName: "api" }],
      allocatePort: async ({ reservedPorts }) => {
        secondRequests.push([...reservedPorts]);
        return secondRequests.length === 1 ? 7310 : 7311;
      },
    });

    expect(secondPlan.get("api")).toBe(7311);
    expect(secondRequests).toEqual([[7310], [7310]]);

    releaseWorkspaceServicePortPlan(firstWorkspace);
    const reusedPlan = await ensureWorkspaceServicePortPlan({
      workspaceId: reusedWorkspace,
      services: [{ scriptName: "api" }],
      allocatePort: async ({ reservedPorts }) => {
        expect([...reservedPorts]).toEqual([7311]);
        return 7310;
      },
    });
    expect(reusedPlan.get("api")).toBe(7310);
  });

  test("preserves a previous plan after refresh failure and accepts a later recovered refresh", async () => {
    const workspaceId = "wave210-refresh-recovery-workspace";
    workspaceIds.push(workspaceId);
    await ensureWorkspaceServicePortPlan({
      workspaceId,
      services: [{ scriptName: "api" }, { scriptName: "web" }],
      allocatePort: async ({ scriptName }) => (scriptName === "api" ? 7320 : 7321),
    });

    let failedAttempts = 0;
    await expect(
      refreshWorkspaceServicePort({
        workspaceId,
        service: { scriptName: "api" },
        allocatePort: async ({ reservedPorts }) => {
          failedAttempts += 1;
          expect([...reservedPorts]).toEqual([7321]);
          return 7321;
        },
      }),
    ).rejects.toThrow("Could not allocate a unique port for service 'api' after 10 attempts");
    expect(failedAttempts).toBe(10);

    const unchanged = await ensureWorkspaceServicePortPlan({
      workspaceId,
      services: [],
      allocatePort: async () => {
        throw new Error("no allocation expected");
      },
    });
    expect(Array.from(unchanged.entries())).toEqual([
      ["api", 7320],
      ["web", 7321],
    ]);

    const recovered = await refreshWorkspaceServicePort({
      workspaceId,
      service: { scriptName: "api" },
      allocatePort: async ({ reservedPorts }) => {
        expect([...reservedPorts]).toEqual([7321]);
        return 7322;
      },
    });
    expect(recovered).toBe(7322);
    expect(
      Array.from(
        await ensureWorkspaceServicePortPlan({
          workspaceId,
          services: [],
          allocatePort: async () => {
            throw new Error("no allocation expected");
          },
        }),
      ),
    ).toEqual([
      ["api", 7322],
      ["web", 7321],
    ]);
  });
});
