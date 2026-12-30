import { describe, expect, it } from "vitest";
import {
  asksForFilePanel,
  claimsFilePanelSelectorKey,
  filePanelClaimedSelectorKeys,
  filePanelExtension,
  parseFilePanelSelectorKey,
  resolveFilePanel,
  type FilePanelCandidate,
} from "./resolve";

const source: FilePanelCandidate = {
  id: "builtin:source",
  builtin: true,
  files: "all",
  fileKind: "text",
};
const markdown: FilePanelCandidate = {
  id: "builtin:markdown",
  builtin: true,
  files: { extensions: ["md", "markdown"] },
  fileKind: "text",
};
const richMarkdown: FilePanelCandidate = {
  id: "plugin:notes/markdown",
  builtin: false,
  files: { extensions: ["md"] },
};

describe("file panel resolution", () => {
  it("normalizes extensions and selector keys for names and extensions", () => {
    expect(filePanelExtension("/repo/README.MD")).toBe("md");
    expect(filePanelExtension("/repo/Makefile")).toBe("");
    expect(parseFilePanelSelectorKey("name:Dockerfile")).toEqual({
      kind: "name",
      value: "Dockerfile",
    });
    expect(parseFilePanelSelectorKey("ext:MD")).toEqual({ kind: "ext", value: "MD" });
  });

  it("reports every selector claimed by a panel and matches filename claims", () => {
    const selector = { extensions: ["MD", "txt"], filenames: ["Dockerfile"] };
    expect(filePanelClaimedSelectorKeys(selector)).toEqual([
      "ext:md",
      "ext:txt",
      "name:Dockerfile",
    ]);
    expect(claimsFilePanelSelectorKey(selector, "ext:md")).toBe(true);
    expect(claimsFilePanelSelectorKey(selector, "name:Dockerfile")).toBe(true);
    expect(claimsFilePanelSelectorKey(selector, "name:Makefile")).toBe(false);
  });

  it("prefers an in-tab choice over an association and excludes the source floor", () => {
    const result = resolveFilePanel({
      file: { path: "/repo/README.md", kind: "text" },
      candidates: [markdown, richMarkdown, source],
      associations: { "ext:md": markdown.id },
      choice: richMarkdown.id,
    });

    expect(result.panel).toBe(richMarkdown);
    expect(result.candidates).toEqual([markdown, richMarkdown]);
    expect(result.associatedPanelId).toBe(markdown.id);
    expect(result.selectorKey).toBe("ext:md");
    expect(asksForFilePanel(result.candidates)).toBe(true);
  });
});
