import { describe, expect, test, vi } from "vitest";
import { UsageSourceRegistry } from "./index.js";

function source(id: string, fetch: (input: unknown) => Promise<unknown>) {
  return {
    id,
    label: id,
    discover: async () => [{ key: "account", input: { id } }],
    fetch,
  };
}

describe("usage source registry Wave192 aggregation", () => {
  test("aggregates discovered accounts and refreshes only when forced", async () => {
    const fetch = vi.fn(async () => ({ status: "available", windows: [] }));
    const registry = new UsageSourceRegistry(() => 1_000, 300_000);
    registry.register(source("alpha", fetch));

    const first = await registry.listReports();
    const cached = await registry.listReports();
    const refreshed = await registry.listReports({ forceRefresh: true });

    expect(first).toHaveLength(1);
    expect(first[0]?.id).toBe("alpha:account");
    expect(first[0]?.report.status).toBe("available");
    expect(cached[0]?.id).toBe("alpha:account");
    expect(refreshed[0]?.report.status).toBe("available");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test("shares one in-flight fetch among concurrent report requests", async () => {
    let release: ((value: unknown) => void) | undefined;
    const fetch = vi.fn(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const registry = new UsageSourceRegistry(() => 1_000, 300_000);
    registry.register(source("concurrent", fetch));

    const first = registry.listReports({ forceRefresh: true });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const second = registry.listReports();
    release?.({ status: "available", windows: [] });

    const [left, right] = await Promise.all([first, second]);
    expect(left[0]?.id).toBe("concurrent:account");
    expect(right[0]?.id).toBe("concurrent:account");
    expect(left[0]?.report).toMatchObject({ status: "available" });
    expect(right[0]?.report).toMatchObject({ status: "available" });
  });

  test("keeps a failed source visible and recovers on the next forced refresh", async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("vendor offline"))
      .mockResolvedValueOnce({ status: "available", windows: [] });
    const registry = new UsageSourceRegistry(() => 1_000, 300_000);
    registry.register(source("recover", fetch));

    const failed = await registry.listReports({ forceRefresh: true });
    const recovered = await registry.listReports({ forceRefresh: true });

    expect(failed[0]?.report).toMatchObject({ status: "error", error: "vendor offline" });
    expect(recovered[0]?.report).toEqual({ status: "available", windows: [] });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  test("keeps source identities isolated and unregister removes only its reports", async () => {
    const registry = new UsageSourceRegistry(() => 1_000, 300_000);
    registry.register(source("first", async () => ({ status: "available", windows: [] })));
    registry.register(source("second", async () => ({ status: "available", windows: [] })));

    const all = await registry.listReports({ forceRefresh: true });
    expect(all.map((entry) => entry.id).sort()).toEqual(["first:account", "second:account"]);
    registry.unregister("first");
    expect((await registry.listReports()).map((entry) => entry.id)).toEqual(["second:account"]);
  });

  test("does not publish observation data without an agent-owned usage session", async () => {
    const updates: string[] = [];
    const registry = new UsageSourceRegistry(() => 1_000, 300_000);
    registry.register(source("observed", async () => ({ status: "available", windows: [] })));
    registry.subscribe((entry) => updates.push(entry.id));

    await registry.observeUsage("agent-without-report", {
      sourceId: "observed",
      windows: [{ id: "five-hour", label: "Five hour", usedPct: 12 }],
    });
    expect(updates).toEqual([]);

    await registry.listReports({ forceRefresh: true });
    await registry.observeUsage("agent-without-report", {
      sourceId: "observed",
      windows: [{ id: "five-hour", label: "Five hour", usedPct: 12 }],
    });
    expect(updates).toEqual([]);
  });
});
