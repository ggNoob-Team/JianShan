/** @vitest-environment jsdom */
import React, { act } from "react";
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ActionRegistryProvider,
  createActionRegistry,
  createActionScopeStore,
  useActionHandler,
} from "@/actions";
import { createKeybindingRegistry, KeybindingRegistryProvider } from "./index";
import { useKeyboardShortcuts } from "./use-shortcuts";
import type { KeyboardInputEvent } from "./internal/overlays";
import type { KeyboardSourceHandlers, KeyboardSourceInput } from "./internal/sources/contract";

const sourceState = vi.hoisted(() => ({
  handlers: null as KeyboardSourceHandlers | null,
  attachCount: 0,
  detachCount: 0,
}));

vi.mock("./internal/sources", () => ({
  attachKeyboardSources: (handlers: KeyboardSourceHandlers) => {
    sourceState.handlers = handlers;
    sourceState.attachCount += 1;
    return () => {
      sourceState.handlers = null;
      sourceState.detachCount += 1;
    };
  },
  publishKeyboardPolicy: () => undefined,
}));
vi.mock("expo-router", () => ({ usePathname: () => "/workspace" }));

function renderTree(
  actions: ReturnType<typeof createActionRegistry>,
  scopes: ReturnType<typeof createActionScopeStore>,
  keybindings: ReturnType<typeof createKeybindingRegistry>,
  props: React.ComponentProps<typeof Harness>,
): React.ReactElement {
  const harness = React.createElement(Harness, props);
  const keybindingProps = Object.assign({ keybindings }, { children: harness });
  const actionProps = Object.assign(
    { actions, scopes },
    { children: React.createElement(KeybindingRegistryProvider, keybindingProps) },
  );
  return React.createElement(ActionRegistryProvider, actionProps);
}

function createMemoryKeyboardEvent(key: string): KeyboardInputEvent {
  return {
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    altKey: true,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
  };
}

function emitKey(key: string): { prevented: boolean; stopped: boolean } {
  let prevented = false;
  let stopped = false;
  const event = createMemoryKeyboardEvent(key);
  event.preventDefault = () => {
    prevented = true;
  };
  event.stopPropagation = () => {
    stopped = true;
  };
  const input: KeyboardSourceInput = {
    event,
    focusScope: "other",
    captureFocusRestore: () => undefined,
  };
  sourceState.handlers?.keyDown(input);
  return { prevented, stopped };
}

function Harness(props: {
  enabled: boolean;
  actionId: string;
  onRun: () => void;
  onClaim?: (event: KeyboardInputEvent) => boolean;
  badgeModifierKey?: string | null;
}) {
  useActionHandler(props.actionId, props.onRun);
  useKeyboardShortcuts({
    enabled: props.enabled,
    isMobile: false,
    badgeModifierKey: props.badgeModifierKey ?? null,
    claimKeyDown: props.onClaim ?? (() => false),
    keyUp: () => undefined,
    blur: () => undefined,
    handled: () => undefined,
  });
  return null;
}

describe("useKeyboardShortcuts upstream AI70 Wave269", () => {
  afterEach(() => {
    sourceState.handlers = null;
    sourceState.attachCount = 0;
    sourceState.detachCount = 0;
  });

  it("routes a binding through the in-memory source and cleans it on unmount", () => {
    const actionId = "memory/shortcut.run";
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    actions.registerAction({ id: actionId, title: "Run" });
    const keybindings = createKeybindingRegistry({ actions, scopes });
    keybindings.registerBinding({ id: "memory-key", actionId, combo: "Alt+K" });
    const runs: string[] = [];
    const rendered = render(
      renderTree(actions, scopes, keybindings, {
        enabled: true,
        actionId,
        onRun: () => runs.push("run"),
      }),
    );

    const result = emitKey("k");
    expect(result.prevented).toBe(true);
    expect(runs).toEqual(["run"]);
    expect(sourceState.attachCount).toBe(1);
    rendered.unmount();
    expect(sourceState.detachCount).toBe(1);
    keybindings.dispose();
  });

  it("lets a claiming surface consume the key before dispatch and restores policy on disabled state", () => {
    const actionId = "memory/claimed.run";
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    actions.registerAction({ id: actionId, title: "Run" });
    const keybindings = createKeybindingRegistry({ actions, scopes });
    keybindings.registerBinding({ id: "claimed-key", actionId, combo: "Alt+Q" });
    const runs: string[] = [];
    const rendered = render(
      renderTree(actions, scopes, keybindings, {
        enabled: true,
        actionId,
        onRun: () => runs.push("run"),
        onClaim: () => true,
      }),
    );

    const result = emitKey("q");
    expect(result.prevented).toBe(true);
    expect(result.stopped).toBe(true);
    expect(runs).toEqual([]);
    rendered.rerender(
      renderTree(actions, scopes, keybindings, {
        enabled: false,
        actionId,
        onRun: () => runs.push("run"),
      }),
    );
    expect(sourceState.detachCount).toBe(1);
    keybindings.dispose();
  });

  it("resets modifier policy when badge strategy changes and handles blur cleanup", () => {
    const actionId = "memory/modifier.run";
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    actions.registerAction({ id: actionId, title: "Run" });
    const keybindings = createKeybindingRegistry({ actions, scopes });
    const blurred: string[] = [];
    const rendered = render(
      renderTree(actions, scopes, keybindings, {
        enabled: true,
        actionId,
        badgeModifierKey: "Alt",
        onRun: () => undefined,
      }),
    );
    act(() => {
      sourceState.handlers?.blur();
    });
    rendered.rerender(
      renderTree(actions, scopes, keybindings, {
        enabled: true,
        actionId,
        badgeModifierKey: "Meta",
        onRun: () => blurred.push("changed"),
      }),
    );
    expect(sourceState.attachCount).toBe(1);
    rendered.unmount();
    expect(blurred).toEqual([]);
    keybindings.dispose();
  });
});
