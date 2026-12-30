import { describe, expect, it } from "vitest";
import {
  buildLineDiff,
  extractTaskEntriesFromToolCall,
  parseUnifiedDiff,
} from "./tool-call-parsers";
import {
  describeCompactTimeAgo,
  describeTimeAgo,
  formatCompactTimeAgoAsProse,
  formatDuration,
} from "./time";
import { findAdjacentPane } from "./split-navigation";
import type { SplitNode } from "@/stores/workspace-layout-actions";
import { applyDraftToConfig, configToDraft } from "./project-config-form";

describe("time formatting", () => {
  const now = new Date("2026-12-28T12:00:00.000Z");

  it("uses stable relative thresholds and returns the matching resolution", () => {
    expect(describeTimeAgo(new Date(now.getTime() - 30_000), now)).toEqual({
      label: "just now",
      resolution: "minute",
    });
    expect(describeTimeAgo(new Date(now.getTime() - 5 * 60_000), now)).toEqual({
      label: "5m ago",
      resolution: "minute",
    });
    expect(describeCompactTimeAgo(new Date(now.getTime() - 2 * 60 * 60_000), now)).toEqual({
      label: "2h",
      resolution: "hour",
    });
    expect(describeTimeAgo(new Date("2026-12-01T12:00:00.000Z"), now).resolution).toBe("static");
  });

  it("formats invalid and compound durations deterministically", () => {
    expect(formatDuration(-1)).toBe("0s");
    expect(formatDuration(Number.NaN)).toBe("0s");
    expect(formatDuration(12_345)).toBe("12s");
    expect(formatDuration(2 * 60_000 + 12_000)).toBe("2m 12s");
    expect(formatDuration(2 * 60 * 60_000 + 5 * 60_000)).toBe("2h 5m");
    expect(formatCompactTimeAgoAsProse("now")).toBe("just now");
    expect(formatCompactTimeAgoAsProse("3d")).toBe("3d ago");
  });
});

describe("tool-call parsing", () => {
  it("builds line and word segments for a replacement", () => {
    expect(buildLineDiff("keep old", "keep new")).toEqual([
      {
        type: "remove",
        content: "-keep old",
        segments: [
          { text: "keep ", changed: false },
          { text: "old", changed: true },
        ],
      },
      {
        type: "add",
        content: "+keep new",
        segments: [
          { text: "keep ", changed: false },
          { text: "new", changed: true },
        ],
      },
    ]);
  });

  it("ignores patch metadata and preserves context and headers", () => {
    expect(
      parseUnifiedDiff("diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-old\n+new\n context"),
    ).toEqual([
      { type: "header", content: "@@ -1 +1 @@" },
      { type: "remove", content: "-old" },
      { type: "add", content: "+new" },
      { type: "context", content: " context" },
    ]);
  });

  it("extracts valid Claude and provider-neutral plans while rejecting unrelated tools", () => {
    expect(
      extractTaskEntriesFromToolCall("TodoWrite", {
        todos: [{ content: "ship", status: "in_progress", activeForm: "Shipping" }],
      }),
    ).toEqual([{ text: "Shipping", status: "in_progress", completed: false }]);
    expect(
      extractTaskEntriesFromToolCall("update-plan", {
        plan: [
          { step: "  done ", status: "completed" },
          { step: " ", status: "pending" },
        ],
      }),
    ).toEqual([{ text: "done", status: "completed", completed: true }]);
    expect(extractTaskEntriesFromToolCall("ExitPlanMode", {})).toBeNull();
    expect(extractTaskEntriesFromToolCall("TodoWrite", { todos: [] })).toEqual([]);
  });
});

describe("split navigation", () => {
  const root: SplitNode = {
    kind: "group",
    group: {
      id: "root",
      direction: "horizontal",
      sizes: [0.5, 0.5],
      children: [
        { kind: "pane", pane: { id: "left", tabIds: [], focusedTabId: null } },
        { kind: "pane", pane: { id: "right", tabIds: [], focusedTabId: null } },
      ],
    },
  };

  it("finds a pane in each direction and returns null for unknown focus", () => {
    expect(findAdjacentPane(root, "left", "right")).toBe("right");
    expect(findAdjacentPane(root, "right", "left")).toBe("left");
    expect(findAdjacentPane(root, "left", "up")).toBeNull();
    expect(findAdjacentPane(root, "missing", "right")).toBeNull();
  });
});

describe("project config round trip", () => {
  it("projects lifecycle arrays and ports, then preserves original shapes when applying edits", () => {
    const config = {
      worktree: { setup: ["install", "build"], teardown: "cleanup" },
      scripts: {
        dev: { command: ["serve", "--watch"], type: "web", port: 3000 },
        docs: { command: "docs", port: "auto" },
      },
      metadataGeneration: {
        branchName: { instructions: "branch prompt", extra: "keep" },
        commitMessage: { instructions: "commit prompt" },
      },
    };
    const draft = configToDraft(config);
    expect(draft.setupText).toBe("install\nbuild");
    expect(draft.setupOriginalKind).toBe("array");
    expect(draft.scripts.map((script) => [script.name, script.portText])).toEqual([
      ["dev", "3000"],
      ["docs", "auto"],
    ]);

    draft.setupText = "install\nbuild\ntest";
    const devScript = draft.scripts.find((script) => script.name === "dev");
    if (!devScript) {
      throw new Error("dev script missing from draft");
    }
    devScript.portText = "4000";
    draft.metadataPrompts.branchName = "updated branch";
    const applied = applyDraftToConfig({ draft, base: config });
    expect(applied.worktree?.setup).toEqual(["install", "build", "test"]);
    expect(applied.scripts?.dev?.port).toBe(4000);
    expect(applied.metadataGeneration?.branchName).toMatchObject({
      instructions: "updated branch",
      extra: "keep",
    });
  });
});
