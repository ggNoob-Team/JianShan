import { describe, expect, it } from "vitest";
import type { UsageReportEntry } from "@getpaseo/protocol/messages";
import { render } from "../../output/render.js";
import { usageSchema } from "./presentation.js";

const entry: UsageReportEntry = {
  id: "source:account",
  sourceId: "source",
  sourceLabel: "Acme",
  account: { label: "Work" },
  fetchedAt: "2026-12-28T12:00:00Z",
  icon: undefined,
  report: {
    status: "available",
    planLabel: "Pro",
    windows: [
      {
        id: "weekly",
        label: "Weekly",
        usedPct: 25,
        remainingPct: 75,
        resetsAt: "2027-01-01T00:00:00Z",
        runsOutAt: null,
        shortfallPct: null,
      },
    ],
    balances: [
      {
        id: "credits",
        label: "Credits",
        used: 2,
        remaining: 8,
        limit: 10,
        unit: "usd",
        resetsAt: undefined,
      },
    ],
    details: [{ id: "tier", label: "Tier", value: "Pro" }],
  },
};

describe("usage presentation contract", () => {
  it("renders available windows, balances, details, and freshness", () => {
    const result = { type: "single" as const, data: entry, schema: usageSchema };
    const text = render(result, { noColor: true });
    expect(text).toContain("Report ID: source:account");
    expect(text).toContain("Weekly: 25% used, 75% remaining");
    expect(text).toContain("Credits: 2 used, 8 remaining, 10 limit (usd)");
    expect(text).toContain("Tier: Pro");
  });

  it("renders failed reports with login remedies instead of quota details", () => {
    const failed: UsageReportEntry = {
      ...entry,
      report: {
        status: "unavailable",
        problem: { kind: "rejected", status: 401, refreshedBy: "acme" },
      },
      loginErrors: [{ harness: "Acme", report: { status: "error", error: "login store failed" } }],
    };
    const text = render({ type: "list", data: [failed], schema: usageSchema }, { noColor: true });
    expect(text).toContain("Login rejected (HTTP 401). Run acme to refresh login.");
    expect(text).toContain("Acme: login store failed");
  });
});
