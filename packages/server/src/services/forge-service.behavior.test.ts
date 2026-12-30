import { describe, expect, test } from "vitest";

import type { PullRequestTimelineItem } from "./forge-service.js";
import {
  compareTimelineItems,
  computeChecksStatus,
  normalizeForgeSearchKinds,
  parseOptionalTime,
} from "./forge-service.js";

describe("forge service shared helpers", () => {
  test("normalizes legacy search aliases and supplies neutral defaults", () => {
    expect(normalizeForgeSearchKinds(undefined)).toEqual(["issue", "change_request"]);
    expect(normalizeForgeSearchKinds(["github-issue", "github-pr", "pr", "issue"])).toEqual([
      "issue",
      "change_request",
      "change_request",
      "issue",
    ]);
  });

  test("reduces checks by failure before pending and treats an empty set as none", () => {
    expect(computeChecksStatus([])).toBe("none");
    expect(computeChecksStatus([{ name: "lint", status: "pending", url: null }])).toBe("pending");
    expect(
      computeChecksStatus([
        { name: "lint", status: "pending", url: null },
        { name: "tests", status: "failure", url: null },
      ]),
    ).toBe("failure");
    expect(computeChecksStatus([{ name: "tests", status: "skipped", url: null }])).toBe("success");
  });

  test("parses optional timestamps and orders timeline ties by id", () => {
    expect(parseOptionalTime(undefined)).toBe(0);
    expect(parseOptionalTime("not-a-date")).toBe(0);
    expect(parseOptionalTime("2026-01-01T00:00:00.000Z")).toBe(1767225600000);

    const base = { author: "dev", authorUrl: null, avatarUrl: null, body: "comment", url: "url" };
    const later: PullRequestTimelineItem = { ...base, id: "b", kind: "comment", createdAt: 2 };
    const earlier: PullRequestTimelineItem = { ...base, id: "a", kind: "comment", createdAt: 1 };
    const tie: PullRequestTimelineItem = { ...base, id: "a", kind: "comment", createdAt: 2 };
    expect(compareTimelineItems(earlier, later)).toBeLessThan(0);
    expect(compareTimelineItems(later, tie)).toBeGreaterThan(0);
  });
});
