import type { UsageScope } from "@getpaseo/plugin/server/usage";
import { expect, test, vi } from "vitest";
import { OmpUsageSource } from "./usage.js";
import type { OmpUsageCommandResult } from "./omp.js";

const { runUsageMock } = vi.hoisted(() => ({ runUsageMock: vi.fn() }));

vi.mock("./omp.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./omp.js")>();
  return { ...actual, runOmpUsageCommand: runUsageMock };
});

const globalScope: UsageScope = {
  kind: "global",
  launch: { command: "omp", args: [], env: { OMP_PROFILE: "fixture" } },
};

function payload(
  overrides: Partial<Extract<OmpUsageCommandResult, { status: "ok" }>["payload"]> = {},
) {
  return {
    generatedAt: 1_700_000_000_000,
    reports: [
      {
        provider: "anthropic",
        fetchedAt: 1_700_000_000_000,
        metadata: { email: "fixture@example.invalid", planType: "Team" },
        limits: [
          {
            id: "anthropic-5h",
            label: "5 hour",
            window: { id: "5h", durationMs: 18_000_000, resetsAt: 1_700_018_000_000 },
            amount: { usedFraction: 0.25, unit: "percent" },
            status: "ok",
          },
          {
            id: "credits",
            label: "Credits",
            amount: { used: 2, limit: 10, unit: "credits" },
            status: "ok",
          },
        ],
      },
    ],
    accountsWithoutUsage: [],
    ...overrides,
  };
}

test("OMP usage source discovers opaque accounts and maps windows, balances, and plan metadata", async () => {
  runUsageMock.mockClear();
  runUsageMock.mockResolvedValue({ status: "ok", payload: payload() });
  const source = new OmpUsageSource({
    baseEnv: { OMP_PROFILE: "fixture" },
    now: () => 1_700_000_000_000,
  });

  const accounts = await source.discover(globalScope);
  expect(accounts).toHaveLength(1);
  expect(accounts[0]).toMatchObject({
    label: "Anthropic · fixture@example.invalid",
    harness: "OMP",
    provider: "omp",
  });
  const accountInput = accounts[0]?.input;
  expect(JSON.stringify(accountInput)).not.toContain("fixture");

  const report = await source.fetch(accountInput);
  expect(report).toMatchObject({
    status: "available",
    planLabel: "Team",
    windows: expect.arrayContaining([
      expect.objectContaining({ usedPct: 25, remainingPct: 75, summary: true }),
    ]),
    balances: expect.arrayContaining([
      expect.objectContaining({ id: "credits", used: 2, remaining: 8, limit: 10, unit: "credits" }),
    ]),
  });
  expect(runUsageMock).toHaveBeenCalledTimes(2);
});

test("OMP usage source isolates malformed, unavailable, and expired account snapshots", async () => {
  runUsageMock.mockClear();
  runUsageMock.mockResolvedValueOnce({ status: "malformed", error: "bad fixture JSON" });
  const source = new OmpUsageSource();
  expect(await source.discover(globalScope)).toEqual([]);

  runUsageMock.mockResolvedValueOnce({ status: "unavailable" });
  expect(await source.discover(globalScope)).toEqual([]);

  const expiredSource = new OmpUsageSource();
  runUsageMock.mockResolvedValue({
    status: "ok",
    payload: {
      generatedAt: 1_700_000_000_000,
      reports: [],
      accountsWithoutUsage: [
        {
          provider: "openai-codex",
          type: "oauth",
          email: "expired@example.invalid",
          expires: 1_600_000_000_000,
        },
      ],
    },
  });
  const accounts = await expiredSource.discover(globalScope);
  expect(accounts).toHaveLength(1);
  await expect(expiredSource.fetch(accounts[0]?.input)).resolves.toMatchObject({
    status: "unavailable",
    problem: { kind: "expired", refreshedBy: "omp" },
  });
});

test("OMP usage source coalesces concurrent discovery and recovers after a failed fetch", async () => {
  runUsageMock.mockClear();
  let release!: (result: OmpUsageCommandResult) => void;
  runUsageMock.mockImplementationOnce(
    () =>
      new Promise<OmpUsageCommandResult>((resolve) => {
        release = resolve;
      }),
  );
  const source = new OmpUsageSource();
  const first = source.discover(globalScope);
  const second = source.discover(globalScope);
  expect(runUsageMock).toHaveBeenCalledTimes(1);
  release({ status: "ok", payload: payload() });
  const [firstReports] = await Promise.all([first, second]);
  expect(firstReports).toHaveLength(1);
  const accountInput = firstReports[0]?.input;

  runUsageMock.mockResolvedValueOnce({ status: "error", error: "temporary fixture failure" });
  await expect(source.fetch(accountInput)).resolves.toEqual({
    status: "error",
    error: "temporary fixture failure",
  });
  runUsageMock.mockResolvedValueOnce({ status: "ok", payload: payload() });
  await expect(source.fetch(accountInput)).resolves.toMatchObject({ status: "available" });
});
