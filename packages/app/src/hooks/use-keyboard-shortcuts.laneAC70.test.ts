/** @vitest-environment jsdom */
import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readPressModifiers, createKeybindingRegistry } from "@/keyboard";
import {
  ActionRegistryProvider,
  createActionRegistry,
  createActionScopeStore,
  useActionHandler,
} from "@/actions";

const ACTION_LEFT_SIDEBAR = "paseo/sidebar.toggle.left";
const ACTION_BOTH_SIDEBARS = "paseo/sidebar.toggle.both";
const ACTION_CYCLE_THEME = "paseo/theme.cycle";

interface ShortcutCallbacks {
  toggleAgentList: () => void;
  toggleBothSidebars: () => void;
  cycleTheme: () => void;
}

function registerActions(actions: ReturnType<typeof createActionRegistry>): void {
  actions.registerAction({ id: ACTION_LEFT_SIDEBAR, title: "Toggle left sidebar" });
  actions.registerAction({ id: ACTION_BOTH_SIDEBARS, title: "Toggle both sidebars" });
  actions.registerAction({ id: ACTION_CYCLE_THEME, title: "Cycle theme" });
}

function renderActionHandlers(enabled = true) {
  const scopes = createActionScopeStore();
  const actions = createActionRegistry({ scopes });
  registerActions(actions);
  const callbacks = {
    toggleAgentList: vi.fn(() => undefined),
    toggleBothSidebars: vi.fn(() => undefined),
    cycleTheme: vi.fn(() => undefined),
  } satisfies ShortcutCallbacks;
  const wrapper = ({ children }: { children: ReactNode }) => {
    const providerProps = { actions, scopes, children };
    return createElement(ActionRegistryProvider, providerProps);
  };
  const view = renderHook(
    ({ enabled: currentEnabled }) => {
      useActionHandler(ACTION_LEFT_SIDEBAR, callbacks.toggleAgentList, {
        enabled: currentEnabled,
      });
      useActionHandler(ACTION_BOTH_SIDEBARS, callbacks.toggleBothSidebars, {
        enabled: currentEnabled,
      });
      useActionHandler(ACTION_CYCLE_THEME, callbacks.cycleTheme, {
        enabled: currentEnabled,
      });
    },
    { initialProps: { enabled }, wrapper },
  );
  return { actions, callbacks, view };
}

describe("keyboard shortcut actions", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("dispatches each registered action to its mounted callback", () => {
    const { actions, callbacks } = renderActionHandlers();

    act(() => {
      expect(actions.dispatch(ACTION_LEFT_SIDEBAR)).toBe(true);
      expect(actions.dispatch(ACTION_BOTH_SIDEBARS)).toBe(true);
      expect(actions.dispatch(ACTION_CYCLE_THEME)).toBe(true);
    });

    expect(callbacks.toggleAgentList).toHaveBeenCalledTimes(1);
    expect(callbacks.toggleBothSidebars).toHaveBeenCalledTimes(1);
    expect(callbacks.cycleTheme).toHaveBeenCalledTimes(1);
  });

  it("leaves actions unhandled while disabled and handles them again when enabled", () => {
    const { actions, callbacks, view } = renderActionHandlers(false);

    act(() => {
      expect(actions.canDispatch(ACTION_LEFT_SIDEBAR)).toBe(false);
      expect(actions.dispatch(ACTION_LEFT_SIDEBAR)).toBe(false);
    });
    expect(callbacks.toggleAgentList).not.toHaveBeenCalled();

    view.rerender({ enabled: true });
    act(() => {
      expect(actions.canDispatch(ACTION_LEFT_SIDEBAR)).toBe(true);
      expect(actions.dispatch(ACTION_LEFT_SIDEBAR)).toBe(true);
    });
    expect(callbacks.toggleAgentList).toHaveBeenCalledTimes(1);
  });

  it("unregisters mounted action handlers on unmount", () => {
    const { actions, callbacks, view } = renderActionHandlers();

    act(() => {
      expect(actions.dispatch(ACTION_CYCLE_THEME)).toBe(true);
    });
    expect(callbacks.cycleTheme).toHaveBeenCalledTimes(1);

    view.unmount();
    act(() => {
      expect(actions.canDispatch(ACTION_CYCLE_THEME)).toBe(false);
      expect(actions.dispatch(ACTION_CYCLE_THEME)).toBe(false);
    });
    expect(callbacks.cycleTheme).toHaveBeenCalledTimes(1);
  });
  it("dispatches a Ctrl shortcut from a DOM-like key event and rejects missing modifiers", () => {
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    const callback = vi.fn();
    actions.registerAction({ id: "paseo/test.dom", title: "DOM test" });
    const unregister = actions.registerHandler("paseo/test.dom", callback);
    const bindings = createKeybindingRegistry({ actions, scopes });
    bindings.registerBinding({
      id: "test.dom.ctrl-b",
      actionId: "paseo/test.dom",
      combo: "Ctrl+B",
    });
    const context = {
      isMac: false,
      usesDesktopBindings: true,
      focusScope: "other" as const,
      commandCenterOpen: false,
    };

    expect(
      bindings.dispatchKeyDown(
        {
          key: "b",
          code: "KeyB",
          altKey: false,
          ctrlKey: true,
          metaKey: false,
          shiftKey: false,
          repeat: false,
        },
        context,
      ).handled,
    ).toBe(true);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(
      bindings.dispatchKeyDown(
        {
          key: "b",
          code: "KeyB",
          altKey: false,
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
          repeat: false,
        },
        context,
      ).handled,
    ).toBe(false);
    expect(
      readPressModifiers(
        { ctrlKey: true, shiftKey: false },
        { isMac: false, held: { isDown: () => false } },
      ),
    ).toEqual({ mod: true, shift: false });
    unregister();
    bindings.dispose();
  });

  it("stops dispatch after handler disposal and keeps terminal focus outside the shortcut scope", () => {
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    const callback = vi.fn();
    actions.registerAction({ id: "paseo/test.terminal", title: "Terminal test" });
    const otherScope = scopes.activate("other");
    const unregister = actions.registerHandler("paseo/test.terminal", callback, {
      scope: otherScope,
    });
    const bindings = createKeybindingRegistry({ actions, scopes });
    bindings.registerBinding({
      id: "test.terminal.ctrl-t",
      actionId: "paseo/test.terminal",
      combo: "Ctrl+T",
      when: { focusScope: "other" },
    });
    const event = {
      key: "t",
      code: "KeyT",
      altKey: false,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      repeat: false,
    };
    const terminalContext = {
      isMac: false,
      usesDesktopBindings: true,
      focusScope: "terminal" as const,
      commandCenterOpen: false,
    };
    expect(bindings.dispatchKeyDown(event, terminalContext).handled).toBe(false);
    unregister();
    const otherContext = { ...terminalContext, focusScope: "other" as const };
    expect(bindings.dispatchKeyDown(event, otherContext).handled).toBe(false);
    expect(callback).not.toHaveBeenCalled();
    bindings.dispose();
  });
});
