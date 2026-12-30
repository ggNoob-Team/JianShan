import { describe, expect, test } from "vitest";

import { buildArchivedAgentRecord } from "./agent-archive.js";
import type { StoredAgentRecord } from "./agent-storage.js";

const baseRecord: StoredAgentRecord = {
  id: "agent-archive-manager70",
  provider: "codex",
  cwd: "/workspace/project",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  labels: { kind: "test" },
  metadata: {},
  lastStatus: "running",
  config: { modeId: "plan", model: "gpt-5.4" },
  requiresAttention: true,
  attentionReason: "error",
  attentionTimestamp: "2026-12-02T01:00:00.000Z",
};

describe("archived agent record boundaries", () => {
  test("normalizes only non-terminal statuses and preserves identity metadata", () => {
    const archived = buildArchivedAgentRecord(baseRecord, {
      archivedAt: "2026-12-03T00:00:00.000Z",
      updatedAt: "2026-12-03T00:00:00.000Z",
    });

    expect(archived).toMatchObject({
      id: baseRecord.id,
      provider: baseRecord.provider,
      cwd: baseRecord.cwd,
      labels: baseRecord.labels,
      config: baseRecord.config,
      archivedAt: "2026-12-03T00:00:00.000Z",
      updatedAt: "2026-12-03T00:00:00.000Z",
      lastStatus: "idle",
    });
  });

  test("clears attention for archived error and permission records", () => {
    const archived = buildArchivedAgentRecord(
      {
        ...baseRecord,
        lastStatus: "error",
        attentionReason: "permission",
      },
      {
        archivedAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:01.000Z",
      },
    );

    expect(archived).toMatchObject({
      lastStatus: "error",
      updatedAt: "2026-12-03T00:00:01.000Z",
      requiresAttention: false,
      attentionReason: null,
      attentionTimestamp: null,
    });
  });
});
