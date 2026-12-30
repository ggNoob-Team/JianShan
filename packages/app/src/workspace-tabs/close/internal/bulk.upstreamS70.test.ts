import { describe, expect, it, vi } from "vitest";
import {
  closeBulkWorkspaceTabs,
  classifyBulkClosableTabs,
} from "@/workspace-tabs/close/internal/bulk";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";

function terminalTab(id: string): WorkspaceTabDescriptor {
  return { key: id, tabId: id, kind: "terminal", target: { kind: "terminal", terminalId: id } };
}

describe("official bulk workspace-tab close behavior", () => {
  it("closes layout state before archiving agents and reports an unavailable daemon client", () => {
    const groups = classifyBulkClosableTabs([
      { key: "agent", tabId: "agent", kind: "agent", target: { kind: "agent", agentId: "agent" } },
      terminalTab("terminal"),
    ]);
    const events: string[] = [];
    const warn = vi.fn((_message: string, _payload: object) => {
      events.push("warn");
    });

    closeBulkWorkspaceTabs({
      client: null,
      groups,
      closeLayoutTabs: () => events.push("layout"),
      archiveAgentBatch: () => events.push("archive"),
      logLabel: "workspace tabs",
      warn,
    });

    expect(events).toEqual(["layout", "archive", "warn"]);
    expect(warn).toHaveBeenCalledWith(
      "[workspaceTabClose] Failed to bulk close tabs workspace tabs",
      { error: expect.objectContaining({ message: expect.stringContaining("Daemon") }) },
    );
  });

  it("does not archive layout-only agent tabs while still closing them atomically", () => {
    const groups = classifyBulkClosableTabs(
      [
        {
          key: "child",
          tabId: "child",
          kind: "agent",
          target: { kind: "agent", agentId: "child" },
        },
        { key: "root", tabId: "root", kind: "agent", target: { kind: "agent", agentId: "root" } },
      ],
      (agentId) => (agentId === "child" ? "layout-only" : "archive"),
    );
    const closed: Array<{ tabId: string; target: WorkspaceTabDescriptor["target"] }> = [];
    const archive = vi.fn();

    closeBulkWorkspaceTabs({
      client: null,
      groups,
      closeLayoutTabs: (targets) => closed.push(...targets),
      archiveAgentBatch: archive,
      logLabel: "subagents",
    });

    expect(closed).toEqual([
      { tabId: "child", target: { kind: "agent", agentId: "child" } },
      { tabId: "root", target: { kind: "agent", agentId: "root" } },
    ]);
    expect(archive).toHaveBeenCalledWith(["root"]);
  });
});
