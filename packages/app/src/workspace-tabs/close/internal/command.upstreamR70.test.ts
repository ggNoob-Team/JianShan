import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { workspaceRef } from "@/workspace/ref";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { createWorkspaceTabClose } from "./command";

let sequence = 0;

function setup() {
  const workspace = workspaceRef(`close-upstream-r-${++sequence}`, "workspace-1");
  useWorkspaceLayoutStore.getState().setLayoutMode("single-pane");
  const requests: string[][] = [];
  const prompts: string[] = [];
  const answers: boolean[] = [];
  let killSucceeds = false;
  const ports = {
    confirm: async (input: { title: string }) => {
      prompts.push(input.title);
      return answers.shift() ?? false;
    },
    reportError: vi.fn(),
    reportWarning: vi.fn(),
    getClient: () => ({
      async killTerminal(terminalId: string) {
        requests.push(["killTerminal", terminalId]);
        return { terminalId, success: killSucceeds, requestId: "kill" };
      },
      async closeItems() {
        requests.push(["closeItems"]);
        return { agents: [], terminals: [], requestId: "close-items" };
      },
    }),
    setAgentArchiveDesired: () => 1,
    setAgentArchiveDesiredBatch: () => undefined,
    isAgentArchiving: () => false,
    queryClient: new QueryClient(),
  };
  return {
    workspace,
    ports,
    requests,
    prompts,
    answers,
    setKillSucceeds: (value: boolean) => {
      killSucceeds = value;
    },
  };
}

function open(workspaceKey: string, target: WorkspaceTabTarget): string {
  const tabId = useWorkspaceLayoutStore
    .getState()
    .openTab({ workspaceKey, target, intent: "reveal" });
  if (!tabId) throw new Error("Expected a tab id");
  return tabId;
}

function visibleTabIds(workspaceKey: string): string[] {
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
  return collectAllTabs(layout.root).map((tab) => tab.tabId);
}

afterEach(() => {
  useWorkspaceLayoutStore.setState({ layoutByWorkspace: {}, sidePaneIdByWorkspace: {} });
});

describe("workspace tab close command upstream R70", () => {
  it("closes a terminal after a failed kill response and records the cleanup request", async () => {
    const harness = setup();
    const terminal = open(harness.workspace.key, { kind: "terminal", terminalId: "terminal-1" });
    harness.answers.push(true);

    await expect(
      createWorkspaceTabClose(harness.ports).closeTab(harness.workspace.key, terminal),
    ).resolves.toBe(true);
    expect(visibleTabIds(harness.workspace.key)).not.toContain(terminal);
    expect(harness.requests).toEqual([["killTerminal", "terminal-1"]]);
  });

  it("does not mutate layout when the user cancels a terminal close confirmation", async () => {
    const harness = setup();
    const terminal = open(harness.workspace.key, { kind: "terminal", terminalId: "terminal-2" });
    harness.answers.push(false);
    const close = createWorkspaceTabClose(harness.ports);

    await expect(close.closeTab(harness.workspace.key, terminal)).resolves.toBe(false);
    expect(visibleTabIds(harness.workspace.key)).toContain(terminal);
    expect(harness.requests).toEqual([]);
    expect(harness.prompts).toHaveLength(1);
  });
});
