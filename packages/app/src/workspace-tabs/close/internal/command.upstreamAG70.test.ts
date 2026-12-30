import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setPanelInstanceAttributes } from "@/panels/panel-instance-attributes";
import {
  collectAllTabs,
  findPaneById,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { workspaceRef } from "@/workspace/ref";
import { createWorkspaceTabClose } from "./command";

let sequence = 0;
const workspaces: string[] = [];

function createWorkspaceKey(): string {
  const key = workspaceRef(`close-upstream-ag-${++sequence}`, "workspace-1").key;
  workspaces.push(key);
  return key;
}

function open(workspaceKey: string, target: WorkspaceTabTarget): string {
  const tabId = useWorkspaceLayoutStore.getState().openTab({
    workspaceKey,
    target,
    intent: "reveal",
  });
  if (!tabId) throw new Error("Expected a workspace tab id");
  return tabId;
}

function tabIds(workspaceKey: string): string[] {
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
  return layout
    ? collectAllTabs(layout.root)
        .filter(
          (tab) =>
            tab.target.kind !== "files" &&
            tab.target.kind !== "changes_tree" &&
            tab.target.kind !== "new_tab",
        )
        .map((tab) => tab.tabId)
    : [];
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const workspaceKey of workspaces.splice(0)) {
    useWorkspaceLayoutStore.getState().purgeWorkspace(workspaceKey);
  }
});

describe("workspace tab close command upstream AG70", () => {
  it("closes the active middle tab onto its adjacent neighbour and requests that neighbour focus", async () => {
    const workspaceKey = createWorkspaceKey();
    const command = createWorkspaceTabClose({
      confirm: async () => true,
      reportError: vi.fn(),
      getClient: () => null,
      setAgentArchiveDesired: () => 1,
      setAgentArchiveDesiredBatch: () => undefined,
      isAgentArchiving: () => false,
      queryClient: new QueryClient(),
    });
    const first = open(workspaceKey, { kind: "file", path: "first.ts" });
    const active = open(workspaceKey, { kind: "file", path: "active.ts" });
    const next = open(workspaceKey, { kind: "file", path: "next.ts" });
    useWorkspaceLayoutStore.getState().focusTab(workspaceKey, active);
    await expect(command.closeTab(workspaceKey, active)).resolves.toBe(true);

    const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
    expect(tabIds(workspaceKey)).toEqual([first, next]);
    expect(layout.focusedPaneId).toBe("main");
    expect(findPaneById(layout.root, "main")?.focusedTabId).toBe(next);
  });

  it("groups agent and terminal resources, keeps both on a declined prompt, then cleans failed agent undo state", async () => {
    const workspaceKey = createWorkspaceKey();
    const prompts: string[] = [];
    const errors: string[] = [];
    const terminalRequests: Array<{ agentIds?: string[]; terminalIds?: string[] }> = [];
    const archiveBatches: Array<
      ReadonlyArray<{ agentId: string; onError?: (error: unknown) => void }>
    > = [];
    const toasts: Array<{ dismissed: boolean }> = [];
    const answers = [false, true];
    const queryClient = new QueryClient();
    const command = createWorkspaceTabClose({
      confirm: async (input) => {
        prompts.push(input.title);
        return answers.shift() ?? false;
      },
      reportError: (message) => errors.push(message),
      reportWarning: vi.fn(),
      getClient: () => ({
        async killTerminal() {
          return { terminalId: "unused", success: true, requestId: "unused" };
        },
        async closeItems(input) {
          terminalRequests.push(input);
          throw new Error("terminal cleanup unavailable");
        },
      }),
      setAgentArchiveDesired: () => 1,
      setAgentArchiveDesiredBatch: (items) => {
        archiveBatches.push(items);
      },
      isAgentArchiving: () => false,
      showAgentArchivedToast: ({ onDismiss }) => {
        const toast = { dismissed: false };
        toasts.push(toast);
        return () => {
          toast.dismissed = true;
          onDismiss();
        };
      },
      queryClient,
    });
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const stay = open(workspaceKey, { kind: "file", path: "stay.ts" });
    const agent = open(workspaceKey, { kind: "agent", agentId: "agent-bulk" });
    const terminal = open(workspaceKey, { kind: "terminal", terminalId: "terminal-bulk" });

    await expect(command.closeTabs(workspaceKey, [agent, terminal], "others")).resolves.toBe(false);
    expect(tabIds(workspaceKey)).toEqual([stay, agent, terminal]);
    expect(archiveBatches).toEqual([]);
    expect(terminalRequests).toEqual([]);

    await expect(command.closeTabs(workspaceKey, [agent, terminal], "others")).resolves.toBe(true);
    expect(prompts).toHaveLength(2);
    expect(archiveBatches).toHaveLength(1);
    expect(archiveBatches[0]?.map((item) => item.agentId)).toEqual(["agent-bulk"]);
    expect(terminalRequests).toEqual([{ agentIds: [], terminalIds: ["terminal-bulk"] }]);
    expect(tabIds(workspaceKey)).toEqual([stay]);
    expect(toasts).toHaveLength(1);

    archiveBatches[0]?.[0]?.onError?.(new Error("archive failed"));
    await Promise.resolve();
    await Promise.resolve();

    expect(toasts[0]?.dismissed).toBe(true);
    expect(command.reopenClosedTab(workspaceKey)).toBe(false);
    expect(errors).toEqual([]);
    await vi.waitFor(() =>
      expect(warning).toHaveBeenCalledWith(
        "[workspaceTabClose] Failed to bulk close tabs from close other tabs",
        expect.objectContaining({ error: expect.any(Error) }),
      ),
    );
  });

  it("releases the closing guard after a failed discard confirmation and permits a clean retry", async () => {
    const workspace = workspaceRef(`close-upstream-ag-${++sequence}`, "workspace-1");
    workspaces.push(workspace.key);
    const answers = [false, true];
    let prompts = 0;
    const command = createWorkspaceTabClose({
      confirm: async () => {
        prompts += 1;
        return answers.shift() ?? false;
      },
      reportError: vi.fn(),
      getClient: () => null,
      setAgentArchiveDesired: () => 1,
      setAgentArchiveDesiredBatch: () => undefined,
      isAgentArchiving: () => false,
      queryClient: new QueryClient(),
    });
    const file = open(workspace.key, { kind: "file", path: "retry.ts" });
    setPanelInstanceAttributes({ workspace, tabId: file }, { modified: true });

    await expect(command.closeTab(workspace.key, file)).resolves.toBe(false);
    expect(tabIds(workspace.key)).toContain(file);
    await expect(command.closeTab(workspace.key, file)).resolves.toBe(true);

    expect(prompts).toBe(2);
    expect(tabIds(workspace.key)).not.toContain(file);
    setPanelInstanceAttributes({ workspace, tabId: file }, { modified: false });
  });
});
