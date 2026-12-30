import { describe, expect, it } from "vitest";
import { WorkspaceLayoutPersistedStateSchema } from "./workspace-layout-storage";

describe("workspace layout persistence schema", () => {
  const layout = {
    root: {
      kind: "pane" as const,
      pane: {
        id: "main",
        tabIds: ["tab-1"],
        focusedTabId: "tab-1",
        tabs: [
          {
            tabId: "tab-1",
            target: {
              kind: "working_diff" as const,
              focusPath: "src/app.ts",
              mode: "base" as const,
              baseRef: "main",
              ignoreWhitespace: true,
            },
            createdAt: 1,
          },
        ],
      },
    },
    focusedPaneId: "main",
  };

  it("accepts the persisted layout and compatibility fields", () => {
    const parsed = WorkspaceLayoutPersistedStateSchema.parse({
      layoutByWorkspace: { "server:workspace": layout },
      explorerSidebarRatioByWorkspace: { "server:workspace": 0.25 },
      sidePaneIdByWorkspace: { "server:workspace": "explorer" },
      acknowledgedPullRequestByWorkspace: { "server:workspace": "https://pr.example/1" },
    });

    expect(parsed.layoutByWorkspace["server:workspace"]?.focusedPaneId).toBe("main");
    expect(parsed.explorerSidebarRatioByWorkspace).toEqual({ "server:workspace": 0.25 });
  });

  it("rejects unknown persisted fields instead of silently storing them", () => {
    const result = WorkspaceLayoutPersistedStateSchema.safeParse({
      layoutByWorkspace: {},
      unexpected: true,
    });

    expect(result.success).toBe(false);
  });
});
