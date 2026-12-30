import { describe, expect, it, vi } from "vitest";
import {
  classifyAssistantFileLink,
  isFileLookingAssistantToken,
  normalizeInlinePathTarget,
  parseAssistantFileLink,
  parseFileProtocolUrl,
  parseInlinePathToken,
} from "./parse";
import { createInlinePathOpener, resolveInlinePathOpen } from "./path-open";
import { formatFileLinkTooltipPath } from "./tooltip-path";

describe("assistant file links media behavior", () => {
  it("parses supported line suffixes and rejects reversed or URL-like tokens", () => {
    expect(parseInlinePathToken("src/app.ts:12-18")).toEqual({
      raw: "src/app.ts:12-18",
      path: "src/app.ts",
      lineStart: 12,
      lineEnd: 18,
    });
    expect(parseInlinePathToken("src/app.ts (7,3-9)")).toMatchObject({
      path: "src/app.ts",
      lineStart: 7,
      lineEnd: 9,
    });
    expect(parseInlinePathToken("https://example.test/app.ts:12")).toBeNull();
    expect(parseInlinePathToken("src/app.ts:18-12")).toBeNull();
  });

  it("decodes file URLs, line fragments, and href-encoded absolute paths", () => {
    expect(parseFileProtocolUrl("file:///tmp/my%20file.ts#L4-L8")).toEqual({
      raw: "file:///tmp/my%20file.ts#L4-L8",
      path: "/tmp/my file.ts",
      lineStart: 4,
      lineEnd: 8,
    });
    expect(parseFileProtocolUrl("file:///tmp/a.ts#L9-L3")).toBeNull();
    expect(
      parseAssistantFileLink("/tmp/my%20file.ts:4", { decodeHref: true, explicitLink: true }),
    ).toMatchObject({ path: "/tmp/my file.ts", lineStart: 4 });
  });

  it("classifies workspace candidates separately from explicit file links", () => {
    expect(classifyAssistantFileLink("index.ts:10", { workspaceRoot: "/repo" })).toEqual({
      kind: "ambiguousFileCandidate",
      target: { raw: "index.ts:10", path: "/repo/index.ts", lineStart: 10, lineEnd: undefined },
    });
    expect(
      classifyAssistantFileLink("index.ts:10", { workspaceRoot: "/repo", explicitLink: true }),
    ).toEqual({
      kind: "directFile",
      target: { raw: "index.ts:10", path: "/repo/index.ts", lineStart: 10, lineEnd: undefined },
    });
    expect(classifyAssistantFileLink("https://example.test", {})).toEqual({
      kind: "external",
      raw: "https://example.test",
    });
    expect(isFileLookingAssistantToken("src/index.ts")).toBe(true);
    expect(isFileLookingAssistantToken("example.com")).toBe(false);
  });

  it("normalizes opener paths and preserves the newest open request", async () => {
    expect(normalizeInlinePathTarget("/repo/src/index.ts", "/repo")).toEqual({
      directory: "src",
      file: "src/index.ts",
    });
    expect(normalizeInlinePathTarget("/repo/src/", "/repo")).toEqual({ directory: "src" });
    expect(normalizeInlinePathTarget(".", "/repo")).toEqual({ directory: "." });

    const listDirectory = vi.fn(async () => undefined);
    expect(
      await resolveInlinePathOpen({
        file: "src",
        directory: ".",
        workspaceRoot: "/repo",
        client: { listDirectory },
      }),
    ).toEqual({ kind: "directory", directoryPath: "src" });
    const openFile = vi.fn();
    const openDirectory = vi.fn();
    const opener = createInlinePathOpener({
      workspaceRoot: "/repo",
      client: {
        listDirectory: async (_root, path) => {
          if (path === "src/index.ts") throw new Error("not a directory");
        },
        getDirectorySuggestions: async () => ({ entries: [], error: null }),
      },
      openFile,
      openDirectory,
      openOutsideDirectory: vi.fn(),
    });
    await opener.open({ raw: "src/index.ts:2", path: "src/index.ts", lineStart: 2 }, "main");
    expect(openFile).toHaveBeenCalledWith(
      { path: "src/index.ts", lineStart: 2, lineEnd: undefined },
      "main",
    );
    await opener.open({ raw: "src", path: "src" }, "main");
    expect(openDirectory).toHaveBeenCalledWith("src");
  });

  it("formats workspace-relative tooltip paths with line ranges", () => {
    expect(
      formatFileLinkTooltipPath({
        target: { path: "/repo/src/index.ts", lineStart: 3, lineEnd: 7 },
        workspaceRoot: "/repo",
      }),
    ).toBe("src/index.ts:3-7");
    expect(formatFileLinkTooltipPath({ target: { path: "/repo" }, workspaceRoot: "/repo" })).toBe(
      ".",
    );
    expect(formatFileLinkTooltipPath({ target: { path: "notes.md" } })).toBe("notes.md");
  });
});
