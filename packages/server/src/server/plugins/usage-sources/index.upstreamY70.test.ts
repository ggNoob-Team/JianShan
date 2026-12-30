import type { UsageReport } from "@getpaseo/protocol/messages";
import { expect, test } from "vitest";
import { UsageSourceRegistry, type UsageObservation, type UsageSource } from "./index.js";

function availableReport(usedPct: number): UsageReport {
  return {
    status: "available",
    planLabel: "Fixture plan",
    windows: [{ id: "daily", label: "Daily", usedPct }],
  };
}

function source(overrides: Partial<UsageSource> & Pick<UsageSource, "id">): UsageSource {
  return {
    id: overrides.id,
    label: overrides.label ?? overrides.id,
    discover:
      overrides.discover ?? (async () => [{ key: "account", input: { account: "account" } }]),
    fetch: overrides.fetch ?? (async () => availableReport(25)),
    ...(overrides.provider ? { provider: overrides.provider } : {}),
    ...(overrides.providers ? { providers: overrides.providers } : {}),
    ...(overrides.refresh ? { refresh: overrides.refresh } : {}),
  };
}

test("usage registry isolates source failures while aggregating successful accounts", async () => {
  let goodFetches = 0;
  let failedFetches = 0;
  const registry = new UsageSourceRegistry(() => 1_700_000_000_000, 300_000);
  registry.register(
    source({
      id: "good",
      label: "Good source",
      fetch: async () => {
        goodFetches += 1;
        return availableReport(25);
      },
    }),
  );
  registry.register(
    source({
      id: "broken",
      label: "Broken source",
      fetch: async () => {
        failedFetches += 1;
        throw new Error("fixture vendor unavailable");
      },
    }),
  );

  const reports = await registry.listReports();

  expect(reports).toHaveLength(2);
  expect(reports.map((entry) => entry.id).sort()).toEqual(["broken:account", "good:account"]);
  expect(reports.find((entry) => entry.id === "good:account")).toMatchObject({
    sourceId: "good",
    sourceLabel: "Good source",
    report: { status: "available", windows: [{ id: "daily", usedPct: 25 }] },
  });
  expect(reports.find((entry) => entry.id === "broken:account")).toMatchObject({
    sourceId: "broken",
    report: { status: "error", error: "fixture vendor unavailable" },
  });
  expect(goodFetches).toBe(1);
  expect(failedFetches).toBe(1);

  const cached = await registry.listReports();
  expect(cached.map((entry) => entry.id).sort()).toEqual(["broken:account", "good:account"]);
  expect(goodFetches).toBe(1);
  expect(failedFetches).toBe(1);
});

test("usage registry coalesces concurrent discovery and lets forced refresh supersede cached discovery", async () => {
  let discoverCount = 0;
  let releaseDiscovery!: () => void;
  const discoveryGate = new Promise<void>((resolve) => {
    releaseDiscovery = resolve;
  });
  let currentAccount = "first";
  const registry = new UsageSourceRegistry(
    () => 1_700_000_000_000,
    300_000,
    undefined,
    undefined,
    20_000,
    60_000,
  );
  registry.register(
    source({
      id: "coalesced",
      provider: "fixture-provider",
      discover: async () => {
        discoverCount += 1;
        await discoveryGate;
        return [{ key: currentAccount, input: { account: currentAccount } }];
      },
      fetch: async (input) =>
        availableReport(
          typeof input === "object" &&
            input !== null &&
            "account" in input &&
            input.account === "second"
            ? 40
            : 10,
        ),
    }),
  );

  const first = registry.listReports();
  const second = registry.listReports();
  releaseDiscovery();
  const [firstReports, secondReports] = await Promise.all([first, second]);

  expect(discoverCount).toBe(1);
  expect(firstReports.map((entry) => entry.id)).toEqual(["coalesced:first"]);
  expect(secondReports.map((entry) => entry.id)).toEqual(["coalesced:first"]);

  currentAccount = "second";
  const forced = await registry.listReports({ forceRefresh: true });
  expect(discoverCount).toBe(2);
  expect(forced.map((entry) => entry.id)).toEqual(["coalesced:second"]);
  expect(forced[0]?.report).toMatchObject({ status: "available", windows: [{ usedPct: 40 }] });
});

test("usage observations update cached reports, notify listeners, and stop after source cleanup", async () => {
  let fetches = 0;
  const registry = new UsageSourceRegistry(() => 1_700_000_000_000, 300_000, undefined, {
    hasAgent: (id) => id === "agent-1",
    usageSession: (id) =>
      id === "agent-1"
        ? { sessionKey: "session-1", provider: "fixture-provider", model: "fixture-model", env: {} }
        : null,
  });
  registry.register(
    source({
      id: "observed",
      fetch: async () => {
        fetches += 1;
        return availableReport(10);
      },
    }),
  );
  const changed: string[] = [];
  const unsubscribe = registry.subscribe((entry) => changed.push(entry.id));
  const initial = await registry.listReports();
  expect(initial[0]?.report).toMatchObject({ status: "available", windows: [{ usedPct: 10 }] });

  const observation: UsageObservation = {
    sourceId: "observed",
    windows: [{ id: "daily", label: "Daily", usedPct: 55 }],
    planLabel: "Observed plan",
  };
  await registry.observeUsage("agent-1", observation);
  const afterObservation = await registry.listReports();
  expect(afterObservation[0]?.report).toMatchObject({
    status: "available",
    planLabel: "Observed plan",
    windows: [{ id: "daily", usedPct: 55 }],
  });
  expect(fetches).toBe(1);
  expect(changed).toContain("observed:account");

  unsubscribe();
  registry.unregister("observed");
  expect(await registry.listReports()).toEqual([]);
});
