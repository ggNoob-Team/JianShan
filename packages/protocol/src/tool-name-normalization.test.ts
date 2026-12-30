import { describe, expect, it } from "vitest";
import {
  getPaseoToolLeafName,
  getToolLeafName,
  isLikelyExternalToolName,
  isLikelyNamespacedToolName,
  isPaseoToolName,
  isSpeakToolName,
  normalizeToolName,
  tokenizeToolName,
} from "./tool-name-normalization.js";

describe("tool name normalization", () => {
  it("normalizes and tokenizes tool names", () => {
    expect(normalizeToolName("  MCP__PASEO__LIST_FILES  ")).toBe("mcp__paseo__list_files");
    expect(tokenizeToolName("MCP__PASEO__list-files.v2")).toEqual([
      "mcp",
      "paseo",
      "list",
      "files",
      "v2",
    ]);
    expect(getToolLeafName("namespace:tool.action")).toBe("action");
    expect(getToolLeafName("!!!")).toBeNull();
  });

  it.each(["speak", " Speak ", "voice.speak", "mcp__voice__speak"])(
    "recognizes speak tool %s",
    (name) => {
      expect(isSpeakToolName(name)).toBe(true);
      expect(isLikelyExternalToolName(name)).toBe(true);
      expect(isPaseoToolName(name)).toBe(false);
    },
  );

  it.each([
    ["mcp.paseo.list_files", true, false, null],
    ["mcp__paseo__list_files", true, true, "list_files"],
    ["paseo_custom.read", true, true, "read"],
    ["mcp__paseo_tools__read_file", true, true, "read_file"],
    ["mcp__other__read_file", true, false, null],
    ["paseo.read", true, true, "read"],
  ] as const)("classifies namespaced tool %s", (name, likelyNamespaced, paseo, leaf) => {
    expect(isLikelyNamespacedToolName(name)).toBe(likelyNamespaced);
    expect(isPaseoToolName(name)).toBe(paseo);
    expect(getPaseoToolLeafName(name)).toBe(leaf);
    expect(isLikelyExternalToolName(name)).toBe(true);
  });

  it.each(["read_file", "mcp_other_read_file", "__", ""])(
    "does not classify unqualified tool %s as external",
    (name) => {
      expect(isLikelyExternalToolName(name)).toBe(false);
      expect(isPaseoToolName(name)).toBe(false);
      expect(getPaseoToolLeafName(name)).toBeNull();
    },
  );
});
