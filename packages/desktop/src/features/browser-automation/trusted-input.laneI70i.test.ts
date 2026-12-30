import { describe, expect, it } from "vitest";
import type { CdpCommandSender } from "./cdp-session-queue.js";
import type { IsolatedKeyboardInputEvent } from "./trusted-input.js";
import {
  dispatchTrustedClick,
  dispatchTrustedDrag,
  dispatchTrustedHover,
  dispatchTrustedKey,
  dispatchTrustedScroll,
} from "./trusted-input.js";

describe("trusted browser input lane I behavior", () => {
  it("dispatches single and double clicks with modifiers and button masks", async () => {
    const commands: Array<{ command: string; params: Record<string, unknown> }> = [];
    const send: CdpCommandSender = async (command, params = {}) => {
      commands.push({ command, params });
      return { ok: true };
    };

    await dispatchTrustedClick(send, { x: 10, y: 20 }, { button: "right", modifiers: ["Control"] });
    expect(commands).toEqual([
      {
        command: "Input.dispatchMouseEvent",
        params: { type: "mouseMoved", x: 10, y: 20, button: "none", modifiers: 2 },
      },
      {
        command: "Input.dispatchMouseEvent",
        params: {
          type: "mousePressed",
          x: 10,
          y: 20,
          button: "right",
          buttons: 2,
          clickCount: 1,
          modifiers: 2,
        },
      },
      {
        command: "Input.dispatchMouseEvent",
        params: {
          type: "mouseReleased",
          x: 10,
          y: 20,
          button: "right",
          buttons: 0,
          clickCount: 1,
          modifiers: 2,
        },
      },
    ]);

    commands.length = 0;
    await dispatchTrustedClick(send, { x: 3, y: 4 }, { doubleClick: true });
    expect(
      commands
        .filter((entry) => entry.params.type !== "mouseMoved")
        .map((entry) => entry.params.clickCount),
    ).toEqual([1, 1, 2, 2]);
  });

  it("dispatches hover, drag, and scroll as isolated CDP mouse events", async () => {
    const commands: Array<{ command: string; params: Record<string, unknown> }> = [];
    const send: CdpCommandSender = async (command, params = {}) => {
      commands.push({ command, params });
      return null;
    };

    await dispatchTrustedHover(send, { x: 1, y: 2 });
    await dispatchTrustedDrag(send, { x: 1, y: 2 }, { x: 9, y: 10 });
    await dispatchTrustedScroll(send, { x: 5, y: 6 }, -3, 8);

    expect(commands.map((entry) => entry.params)).toEqual([
      { type: "mouseMoved", x: 1, y: 2, button: "none" },
      { type: "mouseMoved", x: 1, y: 2, button: "none" },
      { type: "mousePressed", x: 1, y: 2, button: "left", buttons: 1, clickCount: 1 },
      { type: "mouseMoved", x: 5, y: 6, button: "left", buttons: 1 },
      { type: "mouseMoved", x: 9, y: 10, button: "left", buttons: 1 },
      { type: "mouseReleased", x: 9, y: 10, button: "left", buttons: 0, clickCount: 1 },
      { type: "mouseWheel", x: 5, y: 6, deltaX: -3, deltaY: 8 },
    ]);
  });

  it("maps named and printable keys into isolated key events", () => {
    const events: IsolatedKeyboardInputEvent[] = [];
    dispatchTrustedKey((event) => events.push(event), "Space");
    expect(events).toEqual([
      { type: "keyDown", keyCode: "Space", skipIfUnhandled: true },
      { type: "char", keyCode: " ", skipIfUnhandled: true },
      { type: "keyUp", keyCode: "Space", skipIfUnhandled: true },
    ]);
  });
});
