import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover, fetchUsage } from "./usage.js";
import type { OpenCodeInstall } from "./opencode.js";

async function fixture(contents: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "opencode-go-usage-test-"));
  const authFile = join(root, "auth.json");
  await writeFile(authFile, contents, "utf8");
  return authFile;
}

describe("OpenCode Go usage contract", () => {
  it("discovers only a valid opencode-go API key", async () => {
    const valid = await fixture(JSON.stringify({ "opencode-go": { type: "api", key: "go-key" } }));
    const invalid = await fixture(
      JSON.stringify({ "opencode-go": { type: "oauth", key: "go-key" } }),
    );
    const validInstall: OpenCodeInstall = {
      command: "opencode",
      args: [],
      env: {},
      authFile: valid,
    };
    const invalidInstall: OpenCodeInstall = {
      command: "opencode",
      args: [],
      env: {},
      authFile: invalid,
    };
    try {
      expect(await discover(validInstall)).toHaveLength(1);
      expect(await discover(invalidInstall)).toEqual([]);
    } finally {
      await rm(valid.replace(/\/auth\.json$/, ""), { recursive: true, force: true });
      await rm(invalid.replace(/\/auth\.json$/, ""), { recursive: true, force: true });
    }
  });

  it("maps rolling, weekly, and monthly API windows", async () => {
    const path = await fixture(JSON.stringify({ "opencode-go": { type: "api", key: "go-key" } }));
    try {
      const report = await fetchUsage(
        { store: "file" },
        async (_url, init) => {
          expect(init?.headers).toMatchObject({ Authorization: "Bearer go-key" });
          return new Response(
            JSON.stringify({
              usage: {
                rolling: { status: "ok", percent: 10, resetsAt: "2026-12-28T01:00:00.000Z" },
                weekly: {
                  status: "rate-limited",
                  percent: 80,
                  resetsAt: "2026-12-29T01:00:00.000Z",
                },
                monthly: { status: "ok", percent: 25, resetsAt: "2027-01-01T01:00:00.000Z" },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
        { command: "opencode", args: [], env: {}, authFile: path },
      );
      expect(report).toMatchObject({ status: "available", planLabel: "Go" });
      if (report.status !== "available") throw new Error("Expected available usage report");
      expect(report.windows.map((window) => window.id)).toEqual(["rolling", "weekly", "monthly"]);
      expect(report.windows.map((window) => window.usedPct)).toEqual([10, 80, 25]);
    } finally {
      await rm(path.replace(/\/auth\.json$/, ""), { recursive: true, force: true });
    }
  });

  it("reports rejected credentials without throwing", async () => {
    const path = await fixture(JSON.stringify({ "opencode-go": { type: "api", key: "go-key" } }));
    try {
      await expect(
        fetchUsage({ store: "file" }, async () => new Response(null, { status: 401 }), {
          command: "opencode",
          args: [],
          env: {},
          authFile: path,
        }),
      ).resolves.toEqual({
        status: "unavailable",
        problem: { kind: "rejected", status: 401, refreshedBy: "opencode" },
      });
    } finally {
      await rm(path.replace(/\/auth\.json$/, ""), { recursive: true, force: true });
    }
  });
});
