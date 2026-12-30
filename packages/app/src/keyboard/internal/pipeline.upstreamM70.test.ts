import { describe, expect, it } from "vitest";
import { createActionRegistry, createActionScopeStore } from "@/actions";
import { createKeyboardPipeline } from "./pipeline";
import { createKeybindingRegistry } from "./keybinding-registry";
import { createOverlayRegistry } from "./overlays";
import type { KeyboardInputEvent } from "./overlays";
import { nativeKeyboardInput } from "./sources/contract";

function event(overrides: Partial<KeyboardInputEvent> = {}): KeyboardInputEvent {
  return {
    key: "j",
    code: "KeyJ",
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    preventDefault() {},
    stopPropagation() {},
    ...overrides,
  };
}

function harness() {
  const scopes = createActionScopeStore();
  const actions = createActionRegistry({ scopes });
  const keybindings = createKeybindingRegistry({ actions, scopes });
  const overlays = createOverlayRegistry();
  const pipeline = createKeyboardPipeline({
    getContext: () => ({ isMac: false, usesDesktopBindings: true, commandCenterOpen: false }),
    keybindings,
    isCapturing: () => false,
    overlays,
  });
  return { actions, keybindings, overlays, pipeline };
}

describe("keyboard pipeline upstream behavior", () => {
  it("lets the highest overlay consume a key before keybindings and records DOM effects", () => {
    const { actions, keybindings, overlays, pipeline } = harness();
    let ran = 0;
    let prevented = 0;
    let stopped = 0;
    actions.registerAction({
      id: "workspace/test",
      title: "Test",
      run: () => {
        ran += 1;
      },
    });
    keybindings.registerBinding({ id: "test-j", actionId: "workspace/test", combo: "J" });
    overlays.register({
      manageFocus: true,
      getLayer: () => 10,
      getKeys: () => ["j"],
      onKeyDown: () => true,
    });

    const input = nativeKeyboardInput(
      event({
        preventDefault: () => {
          prevented += 1;
        },
        stopPropagation: () => {
          stopped += 1;
        },
      }),
      "other",
    );

    expect(pipeline.keyDown(input)).toBe(true);
    expect(ran).toBe(0);
    expect(prevented).toBe(0);
    expect(stopped).toBe(1);
    pipeline.dispose();
  });

  it("blocks composing, capturing, and beforeResolve-rejected events without dispatching actions", () => {
    const { actions, keybindings, overlays } = harness();
    let ran = 0;
    actions.registerAction({
      id: "workspace/test",
      title: "Test",
      run: () => {
        ran += 1;
      },
    });
    keybindings.registerBinding({ id: "test-j", actionId: "workspace/test", combo: "J" });
    const pipeline = createKeyboardPipeline({
      getContext: () => ({ isMac: false, usesDesktopBindings: true, commandCenterOpen: false }),
      keybindings,
      isCapturing: () => true,
      overlays,
      beforeResolve: () => false,
    });

    expect(pipeline.keyDown(nativeKeyboardInput(event({ isComposing: true }), "other"))).toBe(
      false,
    );
    expect(pipeline.keyDown(nativeKeyboardInput(event(), "other"))).toBe(false);
    expect(ran).toBe(0);
    pipeline.dispose();
  });

  it("dispatches a binding, applies its prevent/stop policy, and reports the handled input", () => {
    const { actions, keybindings, overlays } = harness();
    const handled: string[] = [];
    actions.registerAction({ id: "workspace/test", title: "Test", run: () => {} });
    keybindings.registerBinding({
      id: "test-j",
      actionId: "workspace/test",
      combo: "Ctrl+J",
      preventDefault: true,
      stopPropagation: true,
    });
    const pipeline = createKeyboardPipeline({
      getContext: () => ({ isMac: false, usesDesktopBindings: true, commandCenterOpen: false }),
      keybindings,
      isCapturing: () => false,
      overlays,
      handled: (result, input) => handled.push(`${result.binding?.id}:${input.focusScope}`),
    });
    let prevented = 0;
    let stopped = 0;

    expect(
      pipeline.keyDown(
        nativeKeyboardInput(
          event({
            ctrlKey: true,
            preventDefault: () => {
              prevented += 1;
            },
            stopPropagation: () => {
              stopped += 1;
            },
          }),
          "message-input",
        ),
      ),
    ).toBe(true);
    expect(prevented).toBe(1);
    expect(stopped).toBe(1);
    expect(handled).toEqual(["test-j:message-input"]);
    pipeline.dispose();
  });
});
