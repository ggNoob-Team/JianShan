import { describe, expect, it } from "vitest";
import {
  classifyForResolution,
  fetchDaemonResolution,
  getAmbiguousSuggestionQuery,
  UnresolvedFileLinkError,
} from "./resolver";

describe("assistant file link resolution boundaries", () => {
  it("resolves explicit external links without consulting the workspace", () => {
    expect(
      classifyForResolution({ href: "https://example.com/docs.ts" }, { workspaceRoot: "/repo" }),
    ).toEqual({
      kind: "resolved",
      value: { kind: "external", url: "https://example.com/docs.ts" },
    });
  });

  it("requests a lookup for an ambiguous inline filename and preserves the parsed target", () => {
    expect(
      classifyForResolution(
        { href: "README.md", text: "README.md", sourceType: "inline-code" },
        { workspaceRoot: "/repo" },
      ),
    ).toEqual({
      kind: "needsLookup",
      ambiguousQuery: "README.md",
      token: "README.md",
      target: {
        raw: "README.md",
        path: "/repo/README.md",
        lineStart: undefined,
        lineEnd: undefined,
      },
    });
  });

  it("returns a matched daemon file and sends the bounded suffix query", async () => {
    const requests: unknown[] = [];
    const target = {
      raw: "src/app.ts:12",
      path: "/repo/src/app.ts",
      lineStart: 12,
      lineEnd: undefined,
    };

    await expect(
      fetchDaemonResolution({
        ambiguousQuery: "src/app.ts",
        token: "src/app.ts:12",
        target,
        workspaceRoot: " /repo/ ",
        getDirectorySuggestions: async (input) => {
          requests.push(input);
          return {
            entries: [
              { path: "src/app.ts", kind: "file" },
              { path: "src", kind: "directory" },
            ],
            error: null,
          };
        },
      }),
    ).resolves.toEqual(target);

    expect(requests).toEqual([
      {
        query: "src/app.ts",
        cwd: "/repo/",
        includeFiles: true,
        includeDirectories: false,
        matchMode: "suffix",
        limit: 1,
      },
    ]);
  });

  it("turns missing roots, failed lookups, and error responses into the same actionable error", async () => {
    const input = {
      ambiguousQuery: "README.md",
      token: "README.md",
      target: { raw: "README.md", path: "/repo/README.md" },
    };

    await expect(
      fetchDaemonResolution({
        ...input,
        getDirectorySuggestions: async () => ({ entries: [], error: null }),
      }),
    ).rejects.toBeInstanceOf(UnresolvedFileLinkError);
    await expect(
      fetchDaemonResolution({
        ...input,
        workspaceRoot: "/repo",
        getDirectorySuggestions: async () => {
          throw new Error("offline");
        },
      }),
    ).rejects.toThrow("README.md");
    await expect(
      fetchDaemonResolution({
        ...input,
        workspaceRoot: "/repo",
        getDirectorySuggestions: async () => ({
          entries: [{ path: "README.md", kind: "file" }],
          error: "denied",
        }),
      }),
    ).rejects.toThrow("README.md");
  });

  it("derives a workspace-relative suggestion query for absolute and external targets", () => {
    expect(
      getAmbiguousSuggestionQuery({ raw: "src/app.ts", path: "/repo/src/app.ts" }, "/repo"),
    ).toBe("src/app.ts");
    expect(getAmbiguousSuggestionQuery({ raw: "app.ts", path: "/other/app.ts" }, "/repo")).toBe(
      "app.ts",
    );
  });
});
