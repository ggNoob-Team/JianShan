import { describe, expect, it } from "vitest";

import type { ProviderSnapshotEntry } from "./agent-types.js";
import { compactProviderSnapshot, expandProviderSnapshot } from "./provider-snapshot-codec.js";

describe("provider snapshot compatibility codec", () => {
  it("preserves entries without models and models without thinking options", () => {
    const entries: ProviderSnapshotEntry[] = [
      { provider: "pi", status: "ready", enabled: true },
      {
        provider: "codex",
        status: "ready",
        enabled: false,
        models: [
          {
            provider: "codex",
            id: "gpt-1",
            label: "GPT 1",
            defaultThinkingOptionId: "low",
          },
        ],
      },
    ];
    const compact = compactProviderSnapshot(entries);
    expect(compact).toEqual({
      entries: [
        { provider: "pi", status: "ready", enabled: true },
        {
          provider: "codex",
          status: "ready",
          enabled: false,
          models: [{ id: "gpt-1", label: "GPT 1", defaultThinkingOptionId: "low" }],
        },
      ],
      thinkingSets: [],
    });
    expect(expandProviderSnapshot(compact)).toEqual(entries);
  });

  it("deduplicates distinct thinking sets while preserving optional defaults", () => {
    const options = [{ id: "low", label: "Low" }];
    const entries: ProviderSnapshotEntry[] = [
      {
        provider: "pi",
        status: "ready",
        enabled: true,
        models: [
          { provider: "pi", id: "a", label: "A", thinkingOptions: options },
          { provider: "pi", id: "b", label: "B", thinkingOptions: [...options] },
          {
            provider: "pi",
            id: "c",
            label: "C",
            thinkingOptions: options,
            defaultThinkingOptionId: "low",
          },
        ],
      },
    ];
    const compact = compactProviderSnapshot(entries);
    expect(compact.thinkingSets).toEqual([{ options }, { options, defaultOptionId: "low" }]);
    expect(compact.entries[0]?.models?.map((model) => model.thinkingSet)).toEqual([0, 0, 1]);
    expect(expandProviderSnapshot(compact)).toEqual(entries);
    expect(() => expandProviderSnapshot({ ...compact, thinkingSets: [] })).toThrow(
      "missing thinking set 0",
    );
  });
});
