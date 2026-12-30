import { describe, expect, it } from "vitest";
import {
  WORKSPACE_LABEL_COLORS,
  normalizeWorkspaceLabelName,
  workspaceLabelKey,
} from "./workspace-labels.js";

describe("workspace label helpers", () => {
  it("exposes the stable label color palette", () => {
    expect(WORKSPACE_LABEL_COLORS).toEqual([
      "violet",
      "sky",
      "emerald",
      "orange",
      "pink",
      "indigo",
      "teal",
      "red",
      "amber",
      "blue",
    ]);
  });

  it("collapses whitespace and trims label names", () => {
    expect(normalizeWorkspaceLabelName("  Release\tCandidate\n2026  ")).toBe(
      "Release Candidate 2026",
    );
    expect(normalizeWorkspaceLabelName("already-normalized")).toBe("already-normalized");
  });

  it("builds case-insensitive keys from normalized names", () => {
    expect(workspaceLabelKey("  Release\tCandidate  ")).toBe("release candidate");
    expect(workspaceLabelKey("Release Candidate")).toBe(workspaceLabelKey(" release  candidate "));
  });
});
