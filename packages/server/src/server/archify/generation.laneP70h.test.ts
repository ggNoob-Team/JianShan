import { describe, expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "../agent/agent-manager.js";
import { createPersistedWorkspaceRecord } from "../workspace-registry.js";
import { ArchifyGenerationService } from "./generation.js";

describe("ArchifyGenerationService force-scan and worker configuration", () => {
  test("passes force scan, evidence context, provider model, and mode into one canceled worker", async () => {
    const scanEvidence = vi.fn();
    scanEvidence.mockImplementation(
      async (input: { force?: boolean; cwd: string; workspaceId: string; paseoHome: string }) => {
        expect(input).toEqual({
          force: true,
          cwd: "/repo",
          workspaceId: "workspace-1",
          paseoHome: "/tmp/paseo-archify-generation-laneP70h",
        });
        return {
          workspaceId: "workspace-1",
          revision: "git:forced",
          scannedAt: "2026-12-28T00:00:00.000Z",
          cached: false,
          digest: "evidence-digest",
          digestBytes: 15,
          truncated: false,
          facts: { packages: 0, entryPoints: 0, sourceFiles: 0 },
          anchors: [],
        };
      },
    );
    const createAgent = vi.fn();
    createAgent.mockResolvedValue({ snapshot: { id: "worker-architecture" } });
    const runGenerator = vi.fn(async (_agentId: string, prompt: string) => {
      expect(prompt).toContain("# Pre-scanned repository evidence\nevidence-digest");
      expect(prompt).toContain('1. architecture: artifactId="');
      expect(prompt).toContain("Analysis scope: repository");
      expect(prompt).toContain("Additional user requirements: Focus on the request path");
      expect(prompt).toContain("server");
      return { canceled: true };
    });
    const updates: Array<{ stage: string; status: string; evidenceRevision: string | null }> = [];
    const service = new ArchifyGenerationService({
      paseoHome: "/tmp/paseo-archify-generation-laneP70h",
      workspaceRegistry: {
        get: async (workspaceId) =>
          workspaceId === "workspace-1"
            ? createPersistedWorkspaceRecord({
                workspaceId: "workspace-1",
                projectId: "project-1",
                cwd: "/repo",
                kind: "directory",
                displayName: "Repo",
                createdAt: "2026-12-28T00:00:00.000Z",
                updatedAt: "2026-12-28T00:00:00.000Z",
              })
            : null,
      },
      createAgent,
      agentManager: new AgentManager({ clients: {}, logger: createTestLogger() }),
      logger: createTestLogger(),
      onTaskUpdated: (task) =>
        updates.push({
          stage: task.stage,
          status: task.status,
          evidenceRevision: task.evidenceRevision,
        }),
      deps: { scanEvidence, runGenerator },
    });

    try {
      const task = await service.start({
        workspaceId: "workspace-1",
        types: ["architecture"],
        request: "Focus on the request path",
        scope: "repository",
        anchors: [{ kind: "entry", label: "server", detail: "packages/server/src/server.ts:10" }],
        provider: "codex",
        model: "gpt-5",
        modeId: "analysis",
        forceScan: true,
      });

      expect(task.diagrams[0]?.generatorAgentId).toBe("worker-architecture");
      expect(task.evidenceRevision).toBe("git:forced");
      expect(createAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "codex/gpt-5",
          mode: "analysis",
          internal: true,
          labels: expect.objectContaining({ "paseo.archify-type": "architecture" }),
        }),
      );
      await vi.waitFor(() => expect(service.get("workspace-1")?.status).toBe("canceled"));
      expect(service.get("workspace-1")?.diagrams[0]?.status).toBe("canceled");
      expect(updates.some((update) => update.evidenceRevision === "git:forced")).toBe(true);
    } finally {
      service.dispose();
    }
  });
});
