import { expect, test, vi } from "vitest";

import {
  buildWorkspaceDesktopTabActions,
  buildWorkspaceTabMenuEntries,
  type WorkspaceTabMenuLabels,
} from "./workspace-tab-menu";
import type { WorkspaceTabDescriptor } from "./workspace-tabs-types";

const labels: WorkspaceTabMenuLabels = {
  copyResumeCommand: "Resume",
  copyAgentId: "Agent ID",
  evolutionGraph: "Evolution",
  copyTerminalId: "Terminal ID",
  rename: "Rename",
  closeAbove: "Above",
  closeBelow: "Below",
  closeLeft: "Left",
  closeRight: "Right",
  closeOthers: "Others",
  reloadAgent: "Reload",
  reloadAgentTooltip: "Reload tooltip",
  close: "Close",
};

function agentTab(): WorkspaceTabDescriptor {
  return {
    key: "agent-1",
    tabId: "agent-1",
    kind: "agent",
    target: { kind: "agent", agentId: "agent-1" },
  };
}

function menuInput(overrides: Partial<Parameters<typeof buildWorkspaceTabMenuEntries>[0]> = {}) {
  return {
    surface: "desktop" as const,
    tab: agentTab(),
    index: 1,
    tabCount: 3,
    menuTestIDBase: "workspace-tab-context-agent-1",
    labels,
    onCopyResumeCommand: vi.fn(),
    onCopyAgentId: vi.fn(),
    onCopyTerminalId: vi.fn(),
    onReloadAgent: vi.fn(),
    onRenameTab: vi.fn(),
    onCloseTab: vi.fn(),
    onCloseTabsBefore: vi.fn(),
    onCloseTabsAfter: vi.fn(),
    onCloseOtherTabs: vi.fn(),
    ...overrides,
  };
}

test("uses explicit labels and disables only the close actions that have no neighbors", () => {
  const entries = buildWorkspaceTabMenuEntries(menuInput({ index: 0, tabCount: 1 }));
  const closeBefore = entries.find(
    (entry) => entry.kind === "item" && entry.key === "close-before",
  );
  const closeAfter = entries.find((entry) => entry.kind === "item" && entry.key === "close-after");
  const closeOthers = entries.find(
    (entry) => entry.kind === "item" && entry.key === "close-others",
  );
  expect(closeBefore).toMatchObject({ label: "Left", disabled: true });
  expect(closeAfter).toMatchObject({ label: "Right", disabled: true });
  expect(closeOthers).toMatchObject({ label: "Others", disabled: true });
});

test("invokes typed copy, rename, reload, and close callbacks with the correct IDs", () => {
  const input = menuInput();
  const entries = buildWorkspaceTabMenuEntries(input);
  for (const key of [
    "copy-resume-command",
    "copy-agent-id",
    "rename",
    "reload-agent",
    "close-before",
    "close-after",
    "close-others",
    "close",
  ]) {
    const entry = entries.find((candidate) => candidate.kind === "item" && candidate.key === key);
    if (!entry || entry.kind !== "item") throw new Error(`Missing ${key}`);
    entry.onSelect();
  }
  expect(input.onCopyResumeCommand).toHaveBeenCalledWith("agent-1");
  expect(input.onCopyAgentId).toHaveBeenCalledWith("agent-1");
  expect(input.onRenameTab).toHaveBeenCalledWith(input.tab);
  expect(input.onReloadAgent).toHaveBeenCalledWith("agent-1");
  expect(input.onCloseTabsBefore).toHaveBeenCalledWith("agent-1");
  expect(input.onCloseTabsAfter).toHaveBeenCalledWith("agent-1");
  expect(input.onCloseOtherTabs).toHaveBeenCalledWith("agent-1");
  expect(input.onCloseTab).toHaveBeenCalledWith("agent-1");
});

test("keeps file action placeholders and selects a stable close-button ID", () => {
  const tab: WorkspaceTabDescriptor = {
    key: "file-1",
    tabId: "file-1",
    kind: "file",
    target: { kind: "file", path: "src/app.ts" },
  };
  const entries = buildWorkspaceTabMenuEntries({
    ...menuInput({ tab }),
    surface: "mobile",
    index: 0,
    tabCount: 2,
  });
  expect(entries.slice(0, 3).map((entry) => entry.kind)).toEqual([
    "file-actions",
    "file-panel-open-with",
    "separator",
  ]);
  const actions = buildWorkspaceDesktopTabActions({
    ...menuInput({ tab }),
    onCloseTabsToLeft: vi.fn(),
    onCloseTabsToRight: vi.fn(),
  });
  expect(actions.closeButtonTestId).toBe("workspace-file-close-c3JjL2FwcC50cw");
});

test("omits Dream evolution when no handler is supplied and includes it when available", () => {
  const without = buildWorkspaceTabMenuEntries(menuInput());
  expect(without.some((entry) => entry.kind === "item" && entry.key === "dream-evolution")).toBe(
    false,
  );
  const onOpenDreamEvolution = vi.fn();
  const withHandler = buildWorkspaceTabMenuEntries(menuInput({ onOpenDreamEvolution }));
  const entry = withHandler.find(
    (candidate) => candidate.kind === "item" && candidate.key === "dream-evolution",
  );
  if (!entry || entry.kind !== "item") throw new Error("Missing evolution entry");
  entry.onSelect();
  expect(onOpenDreamEvolution).toHaveBeenCalledWith("agent-1");
});
