import { describe, expect, it } from "vitest";
import {
  FORGE_DEFINITIONS,
  FORGE_IDS,
  getForgeDefinition,
  getForgeDefinitionOrNeutral,
} from "./forge-manifest.js";

describe("forge manifest helpers", () => {
  it("lists each built-in forge id and resolves known definitions", () => {
    expect(FORGE_IDS).toEqual(["github", "gitlab", "gitea", "forgejo", "codeberg"]);
    expect(getForgeDefinition("gitlab")).toEqual(FORGE_DEFINITIONS[1]);
    expect(getForgeDefinition("missing")).toBeNull();
  });

  it("resolves definitions supplied by callers", () => {
    const custom = {
      id: "internal",
      displayName: "Internal Forge",
      changeRequestAbbrev: "CR",
      changeRequestNoun: "change request",
      changeRequestNumberPrefix: "~",
      issueNumberPrefix: "@",
      iconKind: "git",
      signIn: null,
    };

    expect(getForgeDefinition("internal", [custom])).toEqual(custom);
    expect(getForgeDefinitionOrNeutral("internal")).toEqual({
      id: "internal",
      displayName: "internal",
      changeRequestAbbrev: "PR",
      changeRequestNoun: "pull request",
      changeRequestNumberPrefix: "#",
      issueNumberPrefix: "#",
      iconKind: "git",
      signIn: null,
    });
  });

  it("synthesizes a neutral definition for an unknown forge", () => {
    expect(getForgeDefinitionOrNeutral("forge-x")).toEqual({
      id: "forge-x",
      displayName: "forge-x",
      changeRequestAbbrev: "PR",
      changeRequestNoun: "pull request",
      changeRequestNumberPrefix: "#",
      issueNumberPrefix: "#",
      iconKind: "git",
      signIn: null,
    });
  });
});
