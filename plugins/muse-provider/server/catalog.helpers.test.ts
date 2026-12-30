import { describe, expect, it } from "vitest";
import type { ProviderLaunch } from "@getpaseo/plugin/server/provider";
import { efforts, launchKey, modes, presentCatalog } from "./catalog.js";

function launch(env: Record<string, string>): ProviderLaunch {
  return { command: "muse", args: ["serve"], env };
}

describe("Muse catalog helpers", () => {
  it("makes cache identity independent of environment insertion order", () => {
    const first = launch({ HOME: "/home/test", META_API_KEY: "secret", PATH: "/bin" });
    const reordered = launch({ PATH: "/bin", META_API_KEY: "secret", HOME: "/home/test" });

    expect(launchKey(first)).toBe(launchKey(reordered));
  });

  it("includes routing credentials but ignores unrelated environment variables", () => {
    const base = launch({ HOME: "/home/test", META_API_KEY: "secret" });
    const unrelated = launch({ HOME: "/home/test", META_API_KEY: "secret", RANDOM: "ignored" });
    const changed = launch({ HOME: "/home/test", META_API_KEY: "different" });

    expect(launchKey(base)).toBe(launchKey(unrelated));
    expect(launchKey(base)).not.toBe(launchKey(changed));
  });

  it("normalizes model variants and fills missing variants with the published effort list", () => {
    const catalog = presentCatalog({
      models: [
        {
          modelId: "meta/muse-spark",
          providerId: "meta",
          displayLabel: "Muse Spark",
          contextLimit: 128000,
          isDefault: true,
          defaultReasoningEffort: "high",
          variants: ["low", "high"],
        },
        {
          modelId: "meta/muse-pro",
          providerId: "meta",
          displayLabel: "Muse Pro",
          contextLimit: null,
          isDefault: false,
          defaultReasoningEffort: null,
          variants: [],
        },
      ],
    });

    expect(catalog.defaultModel).toBe("meta/muse-spark");
    expect(catalog.defaultMode).toBe("onRequest");
    expect(catalog.modes).toEqual(modes);
    expect(catalog.models[0]).toMatchObject({
      id: "meta/muse-spark",
      contextWindowMaxTokens: 128000,
      thinkingOptions: [
        { id: "low", isDefault: false },
        { id: "high", isDefault: true },
      ],
      defaultThinkingOptionId: "high",
      metadata: { providerId: "meta" },
    });
    expect(catalog.models[1]?.thinkingOptions?.map((option) => option.id)).toEqual(efforts);
    expect(catalog.models[1]?.contextWindowMaxTokens).toBeUndefined();
  });
});
