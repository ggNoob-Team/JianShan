import { createInstance, type TFunction } from "i18next";
import { beforeAll, expect, it } from "vitest";
import {
  formatAgo,
  formatAmount,
  formatDeferredRetryLabel,
  formatDisplayPct,
  formatProviderUsageLabel,
  formatResetLabel,
  formatResetTime,
  formatRetryLabel,
  formatRunsOutLabel,
  formatShortAmount,
  formatUsageAccountName,
} from "./format";
import type { UsageReportEntry } from "./types";

const translator = createInstance();
let t: TFunction;
beforeAll(async () => {
  await translator.init({
    lng: "en",
    fallbackLng: "en",
    resources: {
      en: {
        translation: {
          providerUsage: {
            labels: { session: "Session", weekly: "Weekly", codeReview: "Code review" },
            values: { used: "Used {{percentage}}", remaining: "Remaining {{amount}}" },
            timing: {
              resettingNow: "Resetting now",
              resetTimePassed: "Reset time passed",
              retryingIn: "Retrying in {{duration}}",
              deferredRetry: "Deferred retry in {{duration}}",
              runsOutAt: "Runs out at {{time}}",
              justNow: "Just now",
              daysAgo: "{{count}} days ago",
            },
            duration: {
              minutes: "{{count}}m",
              hours: "{{count}}h",
              days: "{{count}}d",
              pair: "{{first}} {{second}}",
            },
          },
        },
      },
    },
  });
  t = translator.getFixedT("en");
});
const localNoon = new Date(2026, 11, 30, 12, 0);
const localReset = new Date(2026, 11, 30, 13, 0);
const now = localNoon.getTime();

function entry(accountLabel?: string): UsageReportEntry {
  return {
    id: "report",
    fetchedAt: localNoon.toISOString(),
    sourceId: "anthropic",
    sourceLabel: "Claude",
    account: { label: accountLabel },
    report: { status: "unavailable", problem: { kind: "no_quota", detail: "none" } },
  };
}

it("formats account labels, provider labels, percentages, and balance units deterministically", () => {
  expect(formatUsageAccountName(entry("work"))).toBe("Claude (work)");
  expect(formatUsageAccountName(entry())).toBe("Claude");
  expect(formatProviderUsageLabel("five_hour", "Session", t)).toBe("Session");
  expect(formatProviderUsageLabel("code_review:weekly", "Code review · Weekly", t)).toBe(
    "Code review · Weekly",
  );
  expect(formatDisplayPct(125, "used", "en-US", t)).toBe("Used 100%");
  expect(formatDisplayPct(-10, "remaining", "en-US", t)).toBe("Remaining 0%");
  expect(formatAmount(0.01234, "usd", "en-US")).toBe("$0.0123");
  expect(formatAmount(12_345, "tokens", "en-US")).toBe("12.3K");
  expect(formatShortAmount(12_000, "usd", "en-US")).toBe("$12.0K");
});

it("formats reset, retry, deferred, calendar, and elapsed states across boundaries", () => {
  expect(formatResetLabel(null, false, now, t)).toBeNull();
  expect(formatResetLabel(localNoon.toISOString(), false, now, t)).toBe("Resetting now");
  expect(formatResetLabel(localNoon.toISOString(), true, now, t)).toBe("Reset time passed");
  expect(formatRetryLabel(new Date(2026, 11, 30, 12, 5).toISOString(), now, t)).toBe(
    "Retrying in 5m",
  );
  expect(formatDeferredRetryLabel(new Date(2026, 11, 30, 12, 5).toISOString(), now, t)).toBe(
    "Deferred retry in 5m",
  );
  expect(formatRetryLabel(new Date(2026, 11, 30, 11, 59).toISOString(), now, t)).toBeNull();
  expect(formatResetTime(localReset.toISOString(), now, t)).not.toBeNull();
  expect(formatRunsOutLabel(localReset.toISOString(), now, t)).toBe(
    `Runs out at ${localReset.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`,
  );
  expect(formatAgo(new Date(2026, 11, 30, 11, 59, 30).toISOString(), now, t)).toBe("Just now");
  expect(formatAgo(new Date(2026, 11, 29, 12, 0).toISOString(), now, t)).toBe("1 days ago");
});

it("returns safe fallbacks for invalid dates and preserves locale-sensitive numeric output", () => {
  expect(formatResetLabel("not-a-date", false, now, t)).toBeNull();
  expect(formatResetTime("not-a-date", now, t)).toBeNull();
  expect(formatRunsOutLabel("not-a-date", now, t)).toBeNull();
  expect(formatAgo("not-a-date", now, t)).toBeNull();
  expect(formatShortAmount(420, "tokens", "en-US")).toBe("420");
  expect(formatAmount(1234.5, "usd", "de-DE")).toContain("1.234");
});
