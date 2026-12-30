import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fetchUsage as fetchClaude } from "./claude-usage-source/server/usage.js";
import { fetchUsage as fetchCodex } from "./codex-usage-source/server/usage.js";
import { fetchUsage as fetchKimi } from "./kimi-usage-source/server/usage.js";
import { fetchUsage as fetchCursor } from "./cursor-usage-source/server/usage.js";
import { fetchUsage as fetchMiniMax } from "./minimax-usage-source/server/usage.js";

interface FetchCall {
  input: RequestInfo | URL;
  init?: RequestInit;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function localFetch(handler: (call: FetchCall) => Response | Promise<Response>): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => handler({ input, init });
}

function fixedResponse(body: unknown, status = 200): (call: FetchCall) => Response {
  return function fixedHandler(_call: FetchCall): Response {
    return jsonResponse(body, status);
  };
}

function kimiSuccess(_call: FetchCall): Response {
  return jsonResponse({
    usage: {
      used: 40,
      limit: 100,
      resetAt: "2027-02-01T00:00:00Z",
      duration: 3600,
      timeUnit: "seconds",
    },
    limits: [
      { detail: { name: "weekly", used: 10, limit: 20, resetAt: "2027-02-08T00:00:00Z" } },
      { detail: { name: "broken", used: "not-a-number" } },
    ],
  });
}

function cursorSuccess(_call: FetchCall): Response {
  return jsonResponse({
    planUsage: {
      totalSpend: 1250,
      includedSpend: 2000,
      bonusSpend: 0,
      remaining: 750,
      limit: 2000,
    },
    billingCycleStart: 1_798_000_000,
    billingCycleEnd: 1_798_086_400,
  });
}

function minimaxSuccess(_call: FetchCall): Response {
  return jsonResponse({
    model_remains: [
      {
        model_name: "MiniMax-M2.7",
        end_time: 1_798_000_000_000,
        weekly_end_time: 1_798_086_400_000,
        current_interval_total_count: 100,
        current_interval_usage_count: 20,
        current_interval_remaining_percent: 80,
        current_weekly_total_count: 1000,
        current_weekly_usage_count: 400,
        current_weekly_remaining_percent: 60,
        current_interval_status: 1,
        current_weekly_status: 2,
      },
    ],
  });
}

async function withEnv<T>(values: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe("built-in usage sources offline quota boundaries", () => {
  it("normalizes Claude windows, scoped limits, plan labels, and refresh throttling", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "lane-k70f-claude-"));
    try {
      const credentials = path.join(root, "credentials.json");
      await writeFile(
        credentials,
        JSON.stringify({
          claudeAiOauth: {
            accessToken: "claude-lane-k70f-token",
            subscriptionType: "pro",
            rateLimitTier: "default_1x",
          },
        }),
      );
      let calls = 0;
      const fetchApi = localFetch(() => {
        calls += 1;
        return jsonResponse({
          five_hour: { utilization: 42, resets_at: "2027-01-01T01:00:00Z" },
          seven_day: { utilization: 70, resets_at: "2027-01-02T00:00:00Z" },
          limits: [
            {
              kind: "weekly_scoped",
              percent: 12,
              resets_at: "2027-01-03T00:00:00Z",
              scope: { model: { id: "opus", display_name: "Opus" }, surface: null },
            },
            { malformed: true },
          ],
          extra_usage: { is_enabled: true },
        });
      });
      const report = await fetchClaude(
        { route: { store: "claude", path: credentials } },
        fetchApi,
        { now: () => 1_000_000 },
      );
      expect(report).toEqual({
        status: "available",
        planLabel: "Pro 1x",
        windows: [
          {
            id: "five_hour",
            durationSeconds: 18_000,
            label: "Session",
            shortLabel: "5h",
            summary: true,
            usedPct: 42,
            remainingPct: 58,
            resetsAt: "2027-01-01T01:00:00Z",
            tone: "ok",
          },
          {
            id: "weekly",
            durationSeconds: 604_800,
            label: "Weekly",
            shortLabel: "wk",
            summary: true,
            usedPct: 70,
            remainingPct: 30,
            resetsAt: "2027-01-02T00:00:00Z",
            tone: "warning",
          },
          {
            id: "weekly_model_opus",
            durationSeconds: 604_800,
            label: "Weekly · Opus",
            shortLabel: "wk Opus",
            usedPct: 12,
            remainingPct: 88,
            resetsAt: "2027-01-03T00:00:00Z",
            tone: "ok",
          },
        ],
        balances: [],
        details: [{ id: "extra_usage", label: "Extra usage", value: "Enabled" }],
      });
      expect(calls).toBe(1);

      let limitedCalls = 0;
      const limitedFetch = localFetch(() => {
        calls += 1;
        limitedCalls += 1;
        if (limitedCalls === 1) return jsonResponse({}, 429, { "retry-after": "60" });
        return jsonResponse({
          five_hour: { utilization: 10, resets_at: "2027-01-01T01:00:00Z" },
          seven_day: { utilization: 20, resets_at: "2027-01-02T00:00:00Z" },
        });
      });
      const firstLimited = await fetchClaude(
        { route: { store: "claude", path: credentials } },
        limitedFetch,
        { now: () => 2_000_000 },
      );
      expect(firstLimited.status).toBe("error");
      if (firstLimited.status !== "error") throw new Error("Expected Claude rate-limit report");
      expect(firstLimited.error).toBe("Rate limited by Claude.");
      if (typeof firstLimited.retryAt !== "string") {
        throw new Error("Expected Claude rate-limit report to include retryAt");
      }
      const retryAtMs = Date.parse(firstLimited.retryAt);
      expect(retryAtMs).toBeGreaterThanOrEqual(2_300_000);
      expect(retryAtMs).toBeLessThanOrEqual(2_360_000);
      const throttled = await fetchClaude(
        { route: { store: "claude", path: credentials } },
        limitedFetch,
        { now: () => 2_000_001 },
      );
      expect(throttled).toEqual(firstLimited);
      expect(limitedCalls).toBe(1);

      const recovered = await fetchClaude(
        { route: { store: "claude", path: credentials } },
        limitedFetch,
        { now: () => 2_400_000 },
      );
      expect(recovered).toMatchObject({ status: "available" });
      expect(limitedCalls).toBe(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("builds Codex quota windows and credits from an isolated auth file", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "lane-k70f-codex-"));
    try {
      const authPath = path.join(root, "auth.json");
      await writeFile(authPath, JSON.stringify({ tokens: { access_token: "codex-token" } }));
      const report = await fetchCodex(
        { route: { store: "codex", path: authPath } },
        localFetch(({ input, init }) => {
          expect(input.toString()).toBe("https://chatgpt.com/backend-api/wham/usage");
          expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer codex-token");
          return jsonResponse({
            plan_type: "pro",
            rate_limit: {
              primary_window: {
                used_percent: 25,
                reset_at: 1_798_000_000,
                limit_window_seconds: 3600,
              },
              secondary_window: {
                used_percent: 80,
                reset_at: 1_798_100_000,
                limit_window_seconds: null,
              },
            },
            credits: { balance: 0 },
          });
        }),
      );
      expect(report).toEqual({
        status: "available",
        planLabel: "pro",
        windows: [
          {
            id: "3600s",
            durationSeconds: 3600,
            label: "1-hour",
            shortLabel: "1h",
            summary: true,
            usedPct: 25,
            remainingPct: 75,
            resetsAt: "2026-12-23T04:26:40.000Z",
            tone: "ok",
          },
          {
            id: "unknown_secondary",
            label: "Secondary limit",
            shortLabel: "",
            summary: true,
            usedPct: 80,
            remainingPct: 20,
            resetsAt: "2026-12-24T08:13:20.000Z",
            tone: "warning",
          },
        ],
        balances: [
          {
            id: "credits",
            label: "Credits",
            shortLabel: "cr",
            remaining: 0,
            unit: "credits",
            tone: "danger",
          },
        ],
        details: [],
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("parses Kimi named limits and classifies rejected or malformed responses", async () => {
    await withEnv({ KIMI_TOKEN: "kimi-lane-k70f-token" }, async () => {
      const report = await fetchKimi(
        { store: "env", locator: "KIMI_TOKEN" },
        localFetch(kimiSuccess),
      );
      expect(report).toEqual({
        status: "available",
        planLabel: undefined,
        windows: [
          {
            id: "coding_usage",
            label: "Usage limit",
            usedPct: 40,
            remainingPct: 60,
            resetsAt: "2027-02-01T00:00:00Z",
            tone: "ok",
          },
          {
            id: "coding_limit_weekly",
            label: "weekly",
            usedPct: 50,
            remainingPct: 50,
            resetsAt: "2027-02-08T00:00:00Z",
            tone: "ok",
          },
          {
            id: "coding_limit_broken",
            label: "broken",
            usedPct: null,
            remainingPct: null,
            resetsAt: null,
            tone: "default",
          },
        ],
        balances: [],
        details: [],
      });
      await expect(
        fetchKimi({ store: "env", locator: "KIMI_TOKEN" }, localFetch(fixedResponse({}, 403))),
      ).resolves.toEqual({ status: "unavailable", problem: { kind: "rejected", status: 403 } });
      await expect(
        fetchKimi({ store: "env", locator: "KIMI_TOKEN" }, localFetch(fixedResponse({}, 500))),
      ).rejects.toThrow("Kimi usage API returned 500");
    });
  });

  it("normalizes Cursor billing reset epochs and reports no plan usage without inventing a balance", async () => {
    await withEnv({ CURSOR_ACCESS_TOKEN: "cursor-lane-k70f-token" }, async () => {
      const report = await fetchCursor(
        { store: "env", locator: "CURSOR_ACCESS_TOKEN" },
        localFetch(cursorSuccess),
      );
      expect(report).toEqual({
        status: "available",
        planLabel: undefined,
        windows: [],
        balances: [
          {
            id: "plan_usage",
            shortLabel: "",
            label: "Plan usage",
            used: 12.5,
            remaining: 7.5,
            limit: 20,
            unit: "usd",
            resetsAt: "2026-12-24T04:26:40.000Z",
            tone: "ok",
          },
        ],
        details: [],
      });
      await expect(
        fetchCursor(
          { store: "env", locator: "CURSOR_ACCESS_TOKEN" },
          localFetch(fixedResponse({}, 401)),
        ),
      ).resolves.toEqual({ status: "unavailable", problem: { kind: "rejected", status: 401 } });
    });
  });

  it("builds MiniMax interval and weekly windows, while separating no-quota from HTTP failure", async () => {
    await withEnv({ MINIMAX_API_KEY: "minimax-lane-k70f-token" }, async () => {
      const report = await fetchMiniMax(
        { store: "env", locator: "MINIMAX_API_KEY" },
        localFetch(minimaxSuccess),
      );
      expect(report).toEqual({
        status: "available",
        planLabel: undefined,
        windows: [
          {
            id: "interval_MiniMax-M2.7",
            label: "MiniMax-M2.7 · Interval",
            usedPct: 20,
            remainingPct: 80,
            resetsAt: "2026-12-23T04:26:40.000Z",
            tone: "ok",
          },
          {
            id: "weekly_MiniMax-M2.7",
            label: "MiniMax-M2.7 · Weekly",
            usedPct: 40,
            remainingPct: 60,
            resetsAt: "2026-12-24T04:26:40.000Z",
            tone: "danger",
          },
        ],
        balances: [],
        details: [],
      });
      await expect(
        fetchMiniMax(
          { store: "env", locator: "MINIMAX_API_KEY" },
          localFetch(fixedResponse({ base_resp: { status_code: 2062, status_msg: "No plan" } })),
        ),
      ).resolves.toEqual({
        status: "unavailable",
        problem: { kind: "no_quota", detail: "No plan" },
      });
      await expect(
        fetchMiniMax(
          { store: "env", locator: "MINIMAX_API_KEY" },
          localFetch(fixedResponse({}, 500)),
        ),
      ).rejects.toThrow("MiniMax usage API returned 500");
    });
  });
});
