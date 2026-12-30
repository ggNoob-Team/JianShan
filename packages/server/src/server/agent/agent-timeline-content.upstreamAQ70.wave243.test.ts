import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentStorage, parseStoredAgentRecord } from "./agent-storage.js";
import {
  assertPluginTimelineDataSize,
  assertPluginTimelineKind,
  limitAgentTimelineItemContent,
} from "./agent-timeline-content.js";
import { createRestartRecovery } from "./restart-recovery/index.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

describe("agent timeline and restart recovery upstream AQ70 Wave243", () => {
  test("enforces plugin timeline identity and byte limits with exact errors", () => {
    expect(() => assertPluginTimelineKind("paseo-tools")).not.toThrow();
    expect(() => assertPluginTimelineKind("Bad_Plugin")).toThrow(
      "Plugin timeline item kind must start with a lowercase letter",
    );
    expect(() => assertPluginTimelineDataSize({ value: "x" })).not.toThrow();
    expect(() => assertPluginTimelineDataSize({ value: "x".repeat(64 * 1024) })).toThrow(
      "Plugin timeline item data exceeds 65536 bytes",
    );
  });

  test("limits deep and data-url content while preserving stable identity and idempotence", () => {
    const item = limitAgentTimelineItemContent({
      type: "tool_call",
      callId: "stable-call",
      name: "capture",
      status: "completed",
      error: null,
      detail: {
        type: "unknown",
        input: { path: "keep-this-path" },
        output: {
          nested: { deep: { deeper: { value: "x".repeat(100) } } },
          image: `data:image/png;base64,${"A".repeat(300_000)}`,
        },
      },
    });

    expect(item).toMatchObject({
      type: "tool_call",
      callId: "stable-call",
      name: "capture",
      detail: {
        type: "unknown",
        input: { path: "keep-this-path" },
        output: { image: "…[truncated 293.0 KB]" },
      },
    });
    expect(limitAgentTimelineItemContent(item)).toBe(item);
  });

  test("captures running intent, reports a failed resume, and aborts a still-pending wait", async () => {
    const root = await createTempDir("paseo-restart-recovery-upstreamAQ70-");
    const storage = new AgentStorage(join(root, "agents"), createTestLogger());
    await storage.upsert(
      parseStoredAgentRecord({
        id: "recover-me",
        provider: "codex",
        cwd: root,
        lastStatus: "running",
        resumeOnStartup: false,
        createdAt: "2026-12-30T00:00:00.000Z",
        updatedAt: "2026-12-30T00:00:00.000Z",
      }),
    );
    const reports: Array<{ id: string; message: string }> = [];
    const recovery = createRestartRecovery({
      storage,
      settings: () => ({ enabled: true, prompt: "Continue recovery" }),
      eligible: async () => true,
      dispatch: async () => {
        throw new Error("provider unavailable");
      },
      report: (id, error) => {
        reports.push({ id, message: error instanceof Error ? error.message : String(error) });
      },
    });

    await recovery.captureRunningAgents();
    expect((await storage.get("recover-me"))?.resumeOnStartup).toBe(true);
    await recovery.prepareStartup();
    recovery.resumePending();
    await recovery.waitForResume("recover-me", new AbortController().signal);
    expect(reports).toEqual([{ id: "recover-me", message: "provider unavailable" }]);

    const controller = new AbortController();
    controller.abort(new Error("caller canceled"));
    await expect(recovery.waitForResume("missing", controller.signal)).resolves.toBeUndefined();
  });
});
