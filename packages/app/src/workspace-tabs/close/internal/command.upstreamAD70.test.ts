import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { workspaceRef } from "@/workspace/ref";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { createWorkspaceTabClose } from "./command";

let sequence = 0;

function setup() {
  const workspaceKey = workspaceRef(`close-upstream-${++sequence}`, "workspace-1").key;
  useWorkspaceLayoutStore.getState().setLayoutMode("single-pane");
  const requests: string[][] = [];
  const prompts: string[] = [];
  const answers: Array<boolean | Promise<boolean>> = [];
  const errors: string[] = [];
  const toasts: Array<{ onUndo: () => void; onDismiss: () => void; dismissed: boolean }> = [];
  const client = {
    async killTerminal(terminalId: string) {
      requests.push(["killTerminal", terminalId]);
      return { terminalId, success: true, requestId: "kill" };
    },
    async closeItems(input: { agentIds?: string[]; terminalIds?: string[] }) {
      requests.push(["closeItems", ...(input.agentIds ?? []), ...(input.terminalIds ?? [])]);
      return { agents: [], terminals: [], requestId: "close-items" };
    },
  };
  const tabs = createWorkspaceTabClose({
    confirm: async (input) => {
      prompts.push(input.title);
      return answers.shift() ?? false;
    },
    reportError: (message) => errors.push(message),
    getClient: () => client,
    setAgentArchiveDesired: (_serverId, _agentId, _desired, options) => {
      options?.onError?.(new Error("archive failed"));
      return 1;
    },
    setAgentArchiveDesiredBatch: () => undefined,
    isAgentArchiving: () => false,
    showAgentArchivedToast: ({ onUndo, onDismiss }) => {
      const toast = { onUndo, onDismiss, dismissed: false };
      toasts.push(toast);
      return () => {
        toast.dismissed = true;
      };
    },
    queryClient: new QueryClient(),
  });
  return { workspaceKey, tabs, requests, prompts, answers, errors, toasts };
}

function open(workspaceKey: string, target: WorkspaceTabTarget): string {
  const tabId = useWorkspaceLayoutStore.getState().openTab({
    workspaceKey,
    target,
    intent: "reveal",
  });
  if (!tabId) throw new Error("Expected a tab id");
  return tabId;
}

function tabIds(workspaceKey: string): string[] {
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
  return collectAllTabs(layout.root)
    .filter(
      (tab) =>
        tab.target.kind !== "files" &&
        tab.target.kind !== "changes_tree" &&
        tab.target.kind !== "new_tab",
    )
    .map((tab) => tab.tabId);
}

describe("workspace tab close command upstream AD70", () => {
  afterEach(() => {
    useSessionStore.getState().clearSession("close-upstream-1");
  });

  it("restores a closed middle tab after focus moves to its neighbour", async () => {
    const harness = setup();
    const first = open(harness.workspaceKey, { kind: "file", path: "src/first.ts" });
    const middle = open(harness.workspaceKey, { kind: "file", path: "src/middle.ts" });
    const last = open(harness.workspaceKey, { kind: "file", path: "src/last.ts" });

    await expect(harness.tabs.closeTab(harness.workspaceKey, middle)).resolves.toBe(true);
    expect(tabIds(harness.workspaceKey)).toEqual([first, last]);
    expect(harness.tabs.reopenClosedTab(harness.workspaceKey)).toBe(true);
    expect(tabIds(harness.workspaceKey)).toEqual([first, middle, last]);
  });

  it("keeps a terminal tab after confirmation rejection and retries cleanup after approval", async () => {
    const harness = setup();
    const terminal = open(harness.workspaceKey, { kind: "terminal", terminalId: "terminal-1" });
    harness.answers.push(false);

    await expect(harness.tabs.closeTab(harness.workspaceKey, terminal)).resolves.toBe(false);
    expect(tabIds(harness.workspaceKey)).toEqual([terminal]);
    expect(harness.prompts).toHaveLength(1);

    harness.answers.push(true);
    await expect(harness.tabs.closeTab(harness.workspaceKey, terminal)).resolves.toBe(true);
    expect(tabIds(harness.workspaceKey)).toEqual([]);
    expect(harness.requests).toEqual([["killTerminal", "terminal-1"]]);
  });

  it("rejects a duplicate close while the first confirmation is pending and releases the closing state", async () => {
    const harness = setup();
    const terminal = open(harness.workspaceKey, { kind: "terminal", terminalId: "terminal-2" });
    let resolveAnswer: (value: boolean) => void = () => undefined;
    harness.answers.push(
      new Promise<boolean>((resolve) => {
        resolveAnswer = resolve;
      }),
    );

    const first = harness.tabs.closeTab(harness.workspaceKey, terminal);
    await Promise.resolve();
    await expect(harness.tabs.closeTab(harness.workspaceKey, terminal)).resolves.toBe(false);
    resolveAnswer(true);
    await expect(first).resolves.toBe(true);
    expect(tabIds(harness.workspaceKey)).toEqual([]);
  });
});
