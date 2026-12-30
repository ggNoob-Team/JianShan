import { describe, expect, test, vi } from "vitest";
import { UsageSourceRegistry } from "./index.js";

describe("usage source registry lifecycle", () => {
  test("rejects duplicate registration, recovers after fetch failure, and unregisters cleanly", async () => {
    const registry = new UsageSourceRegistry(() => 1_000);
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new Error("usage backend unavailable"))
      .mockResolvedValueOnce({ status: "available", windows: [] });
    const source = {
      id: "offline-source",
      label: "Offline source",
      discover: async () => [{ key: "account", input: {} }],
      fetch,
    };
    registry.register(source);
    expect(() => registry.register(source)).toThrow("Duplicate usage source: offline-source");

    const first = await registry.listReports({ forceRefresh: true });
    expect(first[0]?.report).toMatchObject({ status: "error", error: "usage backend unavailable" });
    const second = await registry.listReports({ forceRefresh: true });
    expect(second[0]?.report).toMatchObject({ status: "available", windows: [] });
    expect(fetch).toHaveBeenCalledTimes(2);

    registry.unregister("offline-source");
    expect(await registry.listReports({ forceRefresh: true })).toEqual([]);
  });
});
