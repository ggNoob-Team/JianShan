/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import type { GitAction, GitActions } from "./policy";
import { GitActionsSplitButton } from "./actions-split-button";

const runGitAction = vi.hoisted(() => vi.fn());

vi.mock("@/keyboard", () => ({ useShortcutKeys: () => null }));
vi.mock("@/git/use-actions", () => ({
  useGitActionRunner: () => runGitAction,
}));
vi.mock("@/hooks/use-shortcut-keys", () => ({
  useShortcutKeys: () => null,
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  DropdownMenuContent: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": testID }, children),
  DropdownMenuItem: ({
    children,
    disabled,
    onSelect,
    pendingLabel,
    status,
    testID,
  }: {
    children?: React.ReactNode;
    disabled?: boolean;
    onSelect?: () => void;
    pendingLabel?: string;
    status?: string;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        "data-testid": testID,
        disabled,
        onClick: onSelect,
      },
      status === "pending" ? pendingLabel : children,
    ),
  DropdownMenuSeparator: () => React.createElement("hr"),
  DropdownMenuTrigger: ({
    accessibilityLabel,
    children,
    testID,
  }: {
    accessibilityLabel?: string;
    children?: React.ReactNode;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      { type: "button", "aria-label": accessibilityLabel, "data-testid": testID },
      children,
    ),
}));
vi.mock("@/components/ui/shortcut", () => ({ Shortcut: () => null }));

void testI18n;

beforeEach(() => {
  runGitAction.mockReset();
  vi.stubGlobal("React", React);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function makeAction(id: GitAction["id"], label: string = id): GitAction {
  return {
    id,
    label,
    pendingLabel: `${label} pending`,
    successLabel: `${label} done`,
    disabled: false,
    status: "idle",
    startsGroup: false,
    handler: vi.fn(),
  };
}

function makeActions(overrides: Partial<GitActions> = {}): GitActions {
  return {
    primary: makeAction("commit", "Commit"),
    secondary: [],
    menu: [],
    ...overrides,
  };
}

describe("git actions split button", () => {
  it("renders no control when there are no available actions", () => {
    render(<GitActionsSplitButton gitActions={makeActions({ primary: null })} />);
    expect(screen.queryByTestId("changes-primary-cta")).toBeNull();
    expect(screen.queryByTestId("changes-actions-menu-trigger")).toBeNull();
  });

  it("runs the primary action and exposes the current status label", () => {
    const primary = makeAction("commit", "Commit changes");
    render(<GitActionsSplitButton gitActions={makeActions({ primary })} />);

    fireEvent.click(screen.getByTestId("changes-primary-cta"));
    expect(runGitAction).toHaveBeenCalledTimes(1);
    expect(runGitAction).toHaveBeenCalledWith(primary);
    expect(screen.getByText("Commit changes")).not.toBeNull();
  });

  it("keeps a disabled primary action inert and includes secondary actions in the menu", () => {
    const primary = { ...makeAction("commit", "Commit"), disabled: true };
    const secondary = makeAction("pull", "Pull");
    const menu = makeAction("push", "Push");
    render(
      <GitActionsSplitButton
        gitActions={makeActions({ primary, secondary: [secondary], menu: [menu] })}
      />,
    );

    fireEvent.click(screen.getByTestId("changes-primary-cta"));
    expect(runGitAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("changes-primary-cta-caret"));
    fireEvent.click(screen.getByTestId("changes-menu-pull"));
    fireEvent.click(screen.getByTestId("changes-overflow-menu"));
    fireEvent.click(screen.getByTestId("changes-menu-push"));
    expect(runGitAction).toHaveBeenNthCalledWith(1, secondary);
    expect(runGitAction).toHaveBeenNthCalledWith(2, menu);
  });

  it("offers every action from the menu-only presentation", () => {
    const primary = makeAction("commit", "Commit");
    const secondary = makeAction("pull", "Pull");
    render(
      <GitActionsSplitButton
        gitActions={makeActions({ primary, secondary: [secondary] })}
        menuOnly
      />,
    );

    expect(screen.getByTestId("changes-actions-menu-trigger")).not.toBeNull();
    fireEvent.click(screen.getByTestId("changes-menu-commit"));
    fireEvent.click(screen.getByTestId("changes-menu-pull"));
    expect(runGitAction).toHaveBeenNthCalledWith(1, primary);
    expect(runGitAction).toHaveBeenNthCalledWith(2, secondary);
  });
});
