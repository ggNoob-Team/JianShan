import { describe, expect, test } from "vitest";

import {
  claudeManifestModelSupportsFastMode,
  normalizeClaudeManifestModelId,
  normalizeClaudeRuntimeModelId,
  resolveClaudeDisabledThinkingForModel,
} from "./model-manifest.js";

describe("Claude model normalization", () => {
  test("normalizes aliases, dated runtime ids, and one-million-context suffixes", () => {
    expect(normalizeClaudeManifestModelId(" claude-opus-5-5 ")).toBe("claude-opus-5-5");
    expect(normalizeClaudeManifestModelId("Claude Opus 4.8[1M]")).toBe("claude-opus-4-8[1m]");
    expect(normalizeClaudeManifestModelId("claude-fable-5-20260101")).toBe("claude-fable-5");
    expect(normalizeClaudeRuntimeModelId("bedrock/claude-opus-5-5-v1")).toBe("claude-opus-5-5");
    expect(normalizeClaudeManifestModelId("openrouter/anthropic/claude-opus-4-8")).toBeNull();
  });

  test("uses model capabilities to resolve fast mode and disabled-thinking fallback", () => {
    expect(claudeManifestModelSupportsFastMode("claude-opus-5-5")).toBe(true);
    expect(claudeManifestModelSupportsFastMode("claude-sonnet-5-5")).toBe(false);
    expect(resolveClaudeDisabledThinkingForModel("claude-opus-5")).toEqual({
      supported: true,
      fallbackThinkingOptionId: "high",
    });
    expect(resolveClaudeDisabledThinkingForModel("claude-mythos-5-1")).toEqual({
      supported: false,
      fallbackThinkingOptionId: "high",
    });
  });
});
