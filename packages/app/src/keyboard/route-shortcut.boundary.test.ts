import { describe, expect, it } from "vitest";
import { createActionRegistry, createActionScopeStore } from "@/actions";
import { createAppShellRuns, returnFromSettings } from "@/core-actions/internal/app-shell-runs";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";

describe("app-shell keyboard action boundaries", () => {
  it("uses one-based workspace indexes and declines invalid or absent indexes", () => {
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    const navigated: Array<{ serverId: string; workspaceId: string }> = [];
    actions.registerAction({
      id: "paseo/workspace.navigate.index",
      title: "Jump to workspace",
      run: createAppShellRuns({
        pathname: () => "/h/server/workspace/current",
        isMobile: () => false,
        router: { push() {}, replace() {}, back() {} },
        selectedWorkspace: () => null,
        navigateToWorkspace: (target) => navigated.push(target),
        navigateToLastWorkspace: () => true,
        cycleWorkspaceSwitcher: () => false,
        openProjectPicker() {},
        toggleAgentList() {},
        cycleTheme() {},
        dispatch: (actionId) => actions.dispatch(actionId),
      })["paseo/workspace.navigate.index"],
    });
    useKeyboardShortcutsStore.getState().setSidebarShortcutWorkspaceTargets([
      { serverId: "server", workspaceId: "workspace-1" },
      { serverId: "server", workspaceId: "workspace-2" },
    ]);

    expect(actions.dispatch("paseo/workspace.navigate.index", { index: 1 })).toBe(true);
    expect(actions.dispatch("paseo/workspace.navigate.index", { index: 0 })).toBe(false);
    expect(actions.dispatch("paseo/workspace.navigate.index", { index: 3 })).toBe(false);
    expect(actions.dispatch("paseo/workspace.navigate.index")).toBe(false);
    expect(navigated).toEqual([{ serverId: "server", workspaceId: "workspace-1" }]);
  });

  it("declines tab index navigation when the action has no payload", () => {
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    actions.registerAction({ id: "paseo/workspace.tab.navigate.index", title: "Tab index" });
    expect(actions.dispatch("paseo/workspace.tab.navigate.index")).toBe(false);
    expect(actions.canDispatch("paseo/workspace.tab.navigate.index")).toBe(false);
  });

  it("returns from settings to the remembered workspace, or the new workspace route", () => {
    const pushed: string[] = [];
    let remembered = 0;
    returnFromSettings({
      navigateToLastWorkspace: () => {
        remembered += 1;
        return true;
      },
      router: {
        push() {},
        replace: (route) => {
          pushed.push(route);
        },
        back() {},
      },
    });
    expect(remembered).toBe(1);
    expect(pushed).toEqual([]);

    returnFromSettings({
      navigateToLastWorkspace: () => false,
      router: {
        push() {},
        replace: (route) => {
          pushed.push(route);
        },
        back() {},
      },
    });
    expect(pushed).toEqual(["/new"]);
  });
});
