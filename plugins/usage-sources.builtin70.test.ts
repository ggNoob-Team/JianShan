import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchUsage as fetchCopilot,
  discover as discoverCopilot,
} from "./copilot-usage-source/server/usage.js";
import {
  extractGrokTokenFromAuth,
  fetchUsage as fetchGrok,
} from "./grok-usage-source/server/usage.js";
import { fetchUsage as fetchOpenCodeGo } from "./opencode-go-usage-source/server/usage.js";
import type { OpenCodeInstall } from "./opencode-go-usage-source/server/opencode.js";
import {
  discover as discoverZai,
  fetchUsage as fetchZai,
} from "./zai-usage-source/server/usage.js";

const temporary: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("builtin usage-source recovery and boundary behavior", () => {
  it("handles Z.ai discovery priority, rejected credentials, empty plans, and details", async () => {
    await expect(discoverZai()).resolves.toEqual([]);
    vi.stubEnv("GLM_API_KEY", "glm-token");
    await expect(discoverZai()).resolves.toEqual([
      { key: "default", input: { store: "env", locator: "GLM_API_KEY" } },
    ]);
    vi.stubEnv("ZAI_API_KEY", "zai-token");
    await expect(discoverZai()).resolves.toEqual([
      { key: "default", input: { store: "env", locator: "ZAI_API_KEY" } },
    ]);

    await expect(
      fetchZai({ store: "env", locator: "ZAI_API_KEY" }, async () => response({}, 403)),
    ).resolves.toEqual({ status: "unavailable", problem: { kind: "rejected", status: 403 } });
    await expect(
      fetchZai({ store: "env", locator: "ZAI_API_KEY" }, async () => response({ data: [] })),
    ).resolves.toEqual({
      status: "unavailable",
      problem: { kind: "no_quota", detail: "No active coding plan" },
    });
    await expect(
      fetchZai({ store: "env", locator: "ZAI_API_KEY" }, async () =>
        response({
          data: [
            {
              productName: "GLM Pro",
              status: "active",
              valid: "2027-01-01",
              purchaseTime: "2026-01-01",
            },
          ],
        }),
      ),
    ).resolves.toEqual({
      status: "available",
      planLabel: "GLM Pro",
      windows: [],
      balances: [],
      details: [
        { id: "status", label: "Status", value: "active" },
        { id: "valid", label: "Valid", value: "2027-01-01" },
        { id: "purchase_time", label: "Purchased", value: "2026-01-01" },
      ],
    });
    await expect(
      fetchZai({ store: "env", locator: "MISSING_ZAI" }, async () => response({})),
    ).rejects.toThrow("Z.ai login store no longer exists");
  });

  it("keeps Copilot discovery and fetch failures actionable without network access", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "copilot-builtin70-"));
    temporary.push(directory);
    vi.stubEnv("HOME", directory);
    vi.stubEnv("APPDATA", "");
    vi.stubEnv("COPILOT_TOKEN", "");
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubEnv("GITHUB_PAT", "");

    await expect(discoverCopilot()).resolves.toEqual([]);
    vi.stubEnv("COPILOT_TOKEN", "token");
    await expect(discoverCopilot()).resolves.toEqual([
      { key: "default", input: { store: "env", locator: "COPILOT_TOKEN" } },
    ]);
    await expect(
      fetchCopilot({ store: "env", locator: "COPILOT_TOKEN" }, async () => response({}, 401)),
    ).resolves.toEqual({ status: "unavailable", problem: { kind: "rejected", status: 401 } });
    await expect(
      fetchCopilot({ store: "env", locator: "COPILOT_TOKEN" }, async () => response({}, 503)),
    ).rejects.toThrow("Copilot usage API returned 503");
    await expect(
      fetchCopilot({ store: "env", locator: "COPILOT_TOKEN" }, async () =>
        response({ copilot_plan: "Business", quota_reset_date: null }),
      ),
    ).resolves.toEqual({
      status: "available",
      planLabel: "Business",
      windows: [],
      balances: [],
      details: [],
    });
    await expect(
      fetchCopilot({ store: "env", locator: "MISSING_COPILOT" }, async () => response({})),
    ).rejects.toThrow("Copilot login store no longer exists");
  });

  it("normalizes Grok auth variants and preserves unfamiliar usage periods", async () => {
    expect(extractGrokTokenFromAuth(null)).toBeNull();
    expect(extractGrokTokenFromAuth({ access_token: "top-level" })).toBe("top-level");
    expect(
      extractGrokTokenFromAuth({
        "https://auth.x.ai::preferred": { key: "preferred" },
        other: { key: "other" },
      }),
    ).toBe("preferred");
    expect(extractGrokTokenFromAuth({ other: { key: "other" } })).toBe("other");
    expect(extractGrokTokenFromAuth({ other: { key: "" } })).toBeNull();

    vi.stubEnv("GROK_API_KEY", "grok-token");
    await expect(
      fetchGrok({ store: "env", locator: "GROK_API_KEY" }, async () => response({}, 403)),
    ).resolves.toEqual({ status: "unavailable", problem: { kind: "rejected", status: 403 } });
    await expect(
      fetchGrok({ store: "env", locator: "GROK_API_KEY" }, async () =>
        response({
          config: {
            monthlyLimit: { val: 100 },
            used: { val: 35 },
            creditUsagePercent: 35,
            currentPeriod: { type: "USAGE_PERIOD_TYPE_UNKNOWN", end: "2027-01-02T00:00:00Z" },
          },
        }),
      ),
    ).resolves.toMatchObject({
      status: "available",
      windows: [
        {
          id: "period:USAGE_PERIOD_TYPE_UNKNOWN",
          label: "USAGE_PERIOD_TYPE_UNKNOWN",
          usedPct: 35,
          resetsAt: "2027-01-02T00:00:00Z",
        },
      ],
      balances: [{ id: "monthly_credits", used: 35, remaining: 65, limit: 100, unit: "credits" }],
    });
  });

  it("uses a temporary OpenCode Go credential file and distinguishes invalid auth from API rejection", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "opencode-go-builtin70-"));
    temporary.push(directory);
    const authPath = path.join(directory, "auth.json");
    await writeFile(authPath, JSON.stringify({ "opencode-go": { type: "api", key: "go-token" } }));
    const install: OpenCodeInstall = { command: "opencode", args: [], env: {}, authFile: authPath };
    await expect(
      fetchOpenCodeGo({ store: "file" }, async () => response({}, 401), install),
    ).resolves.toEqual({
      status: "unavailable",
      problem: { kind: "rejected", status: 401, refreshedBy: "opencode" },
    });
    await expect(
      fetchOpenCodeGo(
        { store: "file" },
        async () =>
          response({
            usage: {
              rolling: { status: "ok", percent: 10, resetsAt: "2027-01-01T00:00:00Z" },
              weekly: { status: "rate-limited", percent: 100, resetsAt: "2027-01-02T00:00:00Z" },
              monthly: { status: "ok", percent: 40, resetsAt: "2027-02-01T00:00:00Z" },
            },
          }),
        install,
      ),
    ).resolves.toMatchObject({
      status: "available",
      planLabel: "Go",
      windows: [
        { id: "rolling", shortLabel: "", usedPct: 10, tone: "ok" },
        { id: "weekly", shortLabel: "wk", usedPct: 100, tone: "danger" },
        { id: "monthly", shortLabel: "mo", usedPct: 40, tone: "ok" },
      ],
    });
    const missingPath = path.join(directory, "missing.json");
    const missingInstall: OpenCodeInstall = {
      command: "opencode",
      args: [],
      env: {},
      authFile: missingPath,
    };
    await expect(
      fetchOpenCodeGo({ store: "file" }, async () => response({}), missingInstall),
    ).rejects.toThrow("OpenCode Go login no longer exists");
  });
});
