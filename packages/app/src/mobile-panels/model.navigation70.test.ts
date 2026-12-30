import { describe, expect, it } from "vitest";
import {
  canBeginMobilePanelGesture,
  createMobilePanelMotionState,
  getMobilePanelAnchor,
  getMobilePanelFrame,
  isMobilePanelGestureCurrent,
  transitionMobilePanel,
} from "./model";

describe("mobile panel state transitions", () => {
  it("maps panel anchors and clamps rendered frames to the rail", () => {
    expect(getMobilePanelAnchor("agent-list")).toBe(-1);
    expect(getMobilePanelAnchor("agent")).toBe(0);
    expect(getMobilePanelAnchor("file-explorer")).toBe(1);
    expect(getMobilePanelFrame(-2, 400)).toEqual({
      leftBackdropOpacity: 1,
      leftTranslateX: -0,
      rightBackdropOpacity: 0,
      rightTranslateX: 400,
    });
    expect(getMobilePanelFrame(2, 400)).toEqual({
      leftBackdropOpacity: 0,
      leftTranslateX: -400,
      rightBackdropOpacity: 1,
      rightTranslateX: 0,
    });
  });

  it("ignores stale commands and emits no animation for a command already in motion", () => {
    const initial = createMobilePanelMotionState({ target: "agent", revision: 2 });
    const stale = transitionMobilePanel(initial, {
      type: "command",
      selection: { target: "file-explorer", revision: 2 },
    });
    expect(stale).toEqual({ state: initial });

    const moving = transitionMobilePanel(
      createMobilePanelMotionState({ target: "agent-list", revision: 3 }),
      { type: "command", selection: { target: "agent-list", revision: 4 } },
    );
    expect(moving.animationTarget).toBeUndefined();
    expect(moving.state).toMatchObject({ target: "agent-list", motionTarget: "agent-list" });
  });

  it("only accepts a gesture from a settled origin and rejects stale finishes", () => {
    const initial = createMobilePanelMotionState({ target: "agent", revision: 0 });
    expect(
      canBeginMobilePanelGesture({
        state: initial,
        origin: "file-explorer",
        destination: "agent",
        position: 0,
      }),
    ).toBe(false);
    expect(
      canBeginMobilePanelGesture({
        state: initial,
        origin: "agent",
        destination: "file-explorer",
        position: -0.01,
      }),
    ).toBe(false);
    expect(
      canBeginMobilePanelGesture({
        state: initial,
        origin: "agent",
        destination: "file-explorer",
        position: 0,
      }),
    ).toBe(true);

    const started = transitionMobilePanel(initial, {
      type: "gesture.begin",
      origin: "agent",
    }).state;
    const staleFinish = transitionMobilePanel(started, {
      type: "gesture.finish",
      startedRevision: 99,
      success: true,
      target: "file-explorer",
    });
    expect(staleFinish).toEqual({ state: started });
    expect(isMobilePanelGestureCurrent(started, 0)).toBe(true);
    expect(isMobilePanelGestureCurrent(started, 1)).toBe(false);
  });

  it("commits a successful gesture only when it changes the selected panel", () => {
    const started = transitionMobilePanel(
      createMobilePanelMotionState({ target: "agent", revision: 7 }),
      { type: "gesture.begin", origin: "agent" },
    ).state;
    const finished = transitionMobilePanel(started, {
      type: "gesture.finish",
      startedRevision: 7,
      success: true,
      target: "file-explorer",
    });
    expect(finished.animationTarget).toBe("file-explorer");
    expect(finished.commit).toEqual({
      startedRevision: 7,
      origin: "agent",
      target: "file-explorer",
    });
    expect(finished.state).toMatchObject({ gesture: null, motionTarget: "file-explorer" });
  });

  it("settles only at the canonical target anchor", () => {
    const state = createMobilePanelMotionState({ target: "file-explorer", revision: 1 });
    expect(
      transitionMobilePanel(state, { type: "position.changed", position: 0.99 }).state,
    ).toEqual(state);
    const settled = transitionMobilePanel(state, {
      type: "position.changed",
      position: 1.001,
    }).state;
    expect(settled.settledTarget).toBe("file-explorer");
  });
});
