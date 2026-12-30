import { afterEach, describe, expect, test } from "vitest";

import {
  ensureWorkspaceServicePortPlan,
  releaseWorkspaceServicePortPlan,
} from "./workspace-service-port-registry.js";

const workspaceIds: string[] = [];

afterEach(() => {
  for (const workspaceId of workspaceIds.splice(0)) releaseWorkspaceServicePortPlan(workspaceId);
});

interface DeferredPort {
  promise: Promise<number>;
  reject(error: Error): void;
  resolve(port: number): void;
}

function createDeferredPort(): DeferredPort {
  let resolvePort: (port: number) => void = () => {};
  let rejectPort: (error: Error) => void = () => {};
  const promise = new Promise<number>((resolve, reject) => {
    resolvePort = resolve;
    rejectPort = reject;
  });
  return { promise, reject: rejectPort, resolve: resolvePort };
}

describe("workspace service port registry pending recovery", () => {
  test("lets a waiter retry after the original allocation fails and keeps the recovered plan", async () => {
    const workspaceId = "wave216-waiter-recovery-workspace";
    workspaceIds.push(workspaceId);
    const allocation = createDeferredPort();
    let firstCalls = 0;
    let waiterCalls = 0;

    const original = ensureWorkspaceServicePortPlan({
      workspaceId,
      services: [{ scriptName: "api" }],
      allocatePort: async () => {
        firstCalls += 1;
        return allocation.promise;
      },
    });
    const waiter = ensureWorkspaceServicePortPlan({
      workspaceId,
      services: [{ scriptName: "api" }],
      allocatePort: async () => {
        waiterCalls += 1;
        return 7400;
      },
    });

    await Promise.resolve();
    expect(firstCalls).toBe(1);
    expect(waiterCalls).toBe(0);
    allocation.reject(new Error("synthetic allocator failure"));

    await expect(original).rejects.toThrow("synthetic allocator failure");
    await expect(waiter).resolves.toEqual(new Map([["api", 7400]]));
    expect(waiterCalls).toBe(1);
    await expect(
      ensureWorkspaceServicePortPlan({
        workspaceId,
        services: [],
        allocatePort: async () => {
          throw new Error("no allocation expected");
        },
      }),
    ).resolves.toEqual(new Map([["api", 7400]]));
  });

  test("cancels both the creator and waiter when the workspace is released while pending", async () => {
    const workspaceId = "wave216-pending-release-workspace";
    workspaceIds.push(workspaceId);
    const allocation = createDeferredPort();
    const creator = ensureWorkspaceServicePortPlan({
      workspaceId,
      services: [{ scriptName: "api" }],
      allocatePort: async () => allocation.promise,
    });
    const waiter = ensureWorkspaceServicePortPlan({
      workspaceId,
      services: [{ scriptName: "api" }, { scriptName: "web", port: 7402 }],
      allocatePort: async () => 7401,
    });

    releaseWorkspaceServicePortPlan(workspaceId);
    allocation.resolve(7401);

    await expect(creator).rejects.toThrow(
      `Workspace service port plan was released while being created for '${workspaceId}'`,
    );
    await expect(waiter).rejects.toThrow(
      `Workspace service port plan was released while being created for '${workspaceId}'`,
    );

    const recoveredWorkspace = "wave216-after-release-workspace";
    workspaceIds.push(recoveredWorkspace);
    await expect(
      ensureWorkspaceServicePortPlan({
        workspaceId: recoveredWorkspace,
        services: [{ scriptName: "api" }],
        allocatePort: async () => 7401,
      }),
    ).resolves.toEqual(new Map([["api", 7401]]));
  });

  test("rejects duplicate explicit ports without poisoning the next valid plan", async () => {
    const workspaceId = "wave216-duplicate-explicit-recovery-workspace";
    workspaceIds.push(workspaceId);
    let allocationCalls = 0;

    await expect(
      ensureWorkspaceServicePortPlan({
        workspaceId,
        services: [
          { scriptName: "api", port: 7410 },
          { scriptName: "web", port: 7410 },
        ],
        allocatePort: async () => {
          allocationCalls += 1;
          return 7411;
        },
      }),
    ).rejects.toThrow("Service 'web' has a duplicate port 7410");
    expect(allocationCalls).toBe(0);

    await expect(
      ensureWorkspaceServicePortPlan({
        workspaceId,
        services: [{ scriptName: "api", port: 7410 }, { scriptName: "web" }],
        allocatePort: async ({ reservedPorts }) => {
          expect([...reservedPorts]).toEqual([7410]);
          return 7411;
        },
      }),
    ).resolves.toEqual(
      new Map([
        ["api", 7410],
        ["web", 7411],
      ]),
    );
  });
});
