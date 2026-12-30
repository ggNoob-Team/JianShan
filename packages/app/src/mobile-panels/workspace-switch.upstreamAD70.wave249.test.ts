import { describe, expect, it, vi } from "vitest";
import type { ActiveWorkspaceSelection } from "@/stores/last-workspace-selection";
import type { MobilePanelSelection } from "@/stores/panel-store";
import {
  createWorkspaceSwitch,
  createWorkspaceSwitchCommand,
  type SwitchDestination,
  type SwitchPresentation,
  type WorkspaceSwitchController,
} from "./workspace-switch";

type WorkspaceKey = `${string}:${string}`;

const hostAWorkspace1: ActiveWorkspaceSelection = { serverId: "host-a", workspaceId: "ws-1" };
const hostAWorkspace2: ActiveWorkspaceSelection = { serverId: "host-a", workspaceId: "ws-2" };
const hostBWorkspace1: ActiveWorkspaceSelection = { serverId: "host-b", workspaceId: "ws-1" };

function keyOf(selection: ActiveWorkspaceSelection): WorkspaceKey {
  return `${selection.serverId}:${selection.workspaceId}`;
}

function requireDestination(
  controller: WorkspaceSwitchController,
  selection: ActiveWorkspaceSelection,
): SwitchDestination {
  const destination = controller.getOpeningDestination(selection.serverId, selection.workspaceId);
  if (!destination) {
    throw new Error(`expected opening destination ${keyOf(selection)}`);
  }
  return destination;
}

function createControllerFixture() {
  const presentations: SwitchPresentation[] = [];
  const prepared: ActiveWorkspaceSelection[] = [];
  const released: ActiveWorkspaceSelection[] = [];
  const navigated: ActiveWorkspaceSelection[] = [];
  const existing = new Set<WorkspaceKey>([
    keyOf(hostAWorkspace1),
    keyOf(hostAWorkspace2),
    keyOf(hostBWorkspace1),
  ]);
  const controller = createWorkspaceSwitch({
    present: (state) => presentations.push(state),
    prepare: (destination) => {
      prepared.push(destination);
      return () => released.push(destination);
    },
    exists: (destination) => existing.has(keyOf(destination)),
    navigate: (destination) => navigated.push(destination),
  });
  return { controller, existing, navigated, presentations, prepared, released };
}

function createCommandFixture(controller: WorkspaceSwitchController) {
  let compactNative = true;
  let focusedWorkspace: ActiveWorkspaceSelection | null = hostAWorkspace1;
  let settledPanel: MobilePanelSelection = { target: "agent-list", revision: 20 };
  let closeRevision = 20;
  const events: string[] = [];
  const directNavigations: ActiveWorkspaceSelection[] = [];
  const existing = new Set<WorkspaceKey>([
    keyOf(hostAWorkspace1),
    keyOf(hostAWorkspace2),
    keyOf(hostBWorkspace1),
  ]);
  const command = createWorkspaceSwitchCommand({
    isCompactNative: () => compactNative,
    getController: () => controller,
    getFocusedWorkspace: () => focusedWorkspace,
    getSettledPanel: () => settledPanel,
    dismissKeyboard: () => events.push("dismiss-keyboard"),
    closeWorkspaceSidebar: () => {
      closeRevision += 1;
      events.push(`close-sidebar:${closeRevision}`);
      settledPanel = { ...settledPanel, revision: closeRevision };
      return closeRevision;
    },
    workspaceExists: (destination) => existing.has(keyOf(destination)),
    navigateToWorkspace: (destination) => directNavigations.push(destination),
  });
  return {
    command,
    directNavigations,
    events,
    setCompactNative(value: boolean) {
      compactNative = value;
    },
    setFocusedWorkspace(value: ActiveWorkspaceSelection | null) {
      focusedWorkspace = value;
    },
    setSettledPanel(value: MobilePanelSelection) {
      settledPanel = value;
      closeRevision = value.revision;
    },
  };
}

describe("workspace switch upstream AD70 wave249", () => {
  it("moves from covered close through recovery to usable content and releases once", () => {
    const fixture = createControllerFixture();
    const listener = vi.fn();
    const unsubscribe = fixture.controller.subscribe(listener);

    const attemptId = fixture.controller.begin(hostAWorkspace2, () => 20);
    expect(fixture.controller.getSnapshot()).toEqual({
      id: attemptId,
      destination: hostAWorkspace2,
      stage: "closing",
      laidOut: false,
      content: { kind: "waiting", reason: "workspace" },
    });
    expect(fixture.controller.getPresentation()).toEqual({ mask: true, indicator: true });
    expect(fixture.controller.isCovering()).toBe(true);

    fixture.controller.settle({ target: "agent-list", revision: 19 });
    expect(fixture.controller.getSnapshot()?.stage).toBe("closing");
    fixture.controller.settle({ target: "agent", revision: 20 });
    const destination = requireDestination(fixture.controller, hostAWorkspace2);
    expect(fixture.navigated).toEqual([hostAWorkspace2]);
    expect(fixture.controller.getSnapshot()?.stage).toBe("opening");
    expect(listener).toHaveBeenCalledTimes(1);

    destination.present({ kind: "waiting", reason: "connection" });
    expect(fixture.controller.getPresentation()).toEqual({ mask: true, indicator: true });
    destination.laidOut();
    expect(fixture.controller.isCovering()).toBe(false);
    expect(fixture.controller.getPresentation()).toEqual({ mask: false, indicator: true });
    expect(fixture.released).toEqual([hostAWorkspace2]);

    destination.present({ kind: "usable", view: "recovery" });
    expect(fixture.controller.getSnapshot()).toBeNull();
    expect(fixture.controller.getPresentation()).toEqual({ mask: false, indicator: false });
    expect(fixture.released).toEqual([hostAWorkspace2]);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("ignores stale destination callbacks after replacement and cleans the active lease on relinquish", () => {
    const fixture = createControllerFixture();
    const firstId = fixture.controller.begin(hostAWorkspace1, () => 30);
    fixture.controller.settle({ target: "agent", revision: 30 });
    const firstDestination = requireDestination(fixture.controller, hostAWorkspace1);
    firstDestination.laidOut();

    const secondId = fixture.controller.begin(hostBWorkspace1, () => 31);
    expect(secondId).toBeGreaterThan(firstId);
    expect(fixture.released).toEqual([hostAWorkspace1]);
    fixture.controller.settle({ target: "agent", revision: 31 });
    const secondDestination = requireDestination(fixture.controller, hostBWorkspace1);

    firstDestination.present({ kind: "usable", view: "chat" });
    firstDestination.laidOut();
    firstDestination.relinquish();
    expect(fixture.controller.getSnapshot()?.destination).toEqual(hostBWorkspace1);
    expect(fixture.controller.getPresentation()).toEqual({ mask: true, indicator: true });

    secondDestination.laidOut();
    secondDestination.relinquish();
    secondDestination.relinquish();
    expect(fixture.controller.getSnapshot()).toBeNull();
    expect(fixture.controller.getPresentation()).toEqual({ mask: false, indicator: false });
    expect(fixture.released).toEqual([hostAWorkspace1, hostBWorkspace1]);
  });

  it("cancels missing destinations and external navigation without leaking preparation", () => {
    const fixture = createControllerFixture();
    fixture.existing.delete(keyOf(hostBWorkspace1));
    fixture.controller.begin(hostBWorkspace1, () => 40);
    fixture.controller.settle({ target: "agent", revision: 40 });
    expect(fixture.controller.getSnapshot()).toBeNull();
    expect(fixture.controller.getPresentation()).toEqual({ mask: false, indicator: false });
    expect(fixture.released).toEqual([hostBWorkspace1]);

    const external = createControllerFixture();
    let invokeExternalNavigation = true;
    const controller = createWorkspaceSwitch({
      present: (state) => external.presentations.push(state),
      prepare: (destination) => {
        external.prepared.push(destination);
        return () => external.released.push(destination);
      },
      exists: () => true,
      navigate: (destination) => {
        external.navigated.push(destination);
        if (invokeExternalNavigation) controller.beforeExternalNavigation();
      },
    });
    controller.begin(hostAWorkspace2, () => 41);
    controller.settle({ target: "agent", revision: 41 });
    expect(controller.getSnapshot()?.stage).toBe("opening");
    expect(external.navigated).toEqual([hostAWorkspace2]);

    controller.routeAction(false);
    expect(controller.getSnapshot()?.stage).toBe("opening");
    controller.beforeExternalNavigation();
    expect(controller.getSnapshot()).toBeNull();
    expect(external.released).toEqual([hostAWorkspace2]);

    invokeExternalNavigation = false;
    controller.begin(hostAWorkspace2, () => 42);
    controller.settle({ target: "agent", revision: 42 });
    controller.routeAction(true);
    expect(controller.getSnapshot()).toBeNull();
    expect(external.released).toEqual([hostAWorkspace2, hostAWorkspace2]);
  });

  it("uses the compact native command only for a focused agent-list switch and falls back to navigation", () => {
    const fixture = createControllerFixture();
    const commandFixture = createCommandFixture(fixture.controller);

    commandFixture.command.openWorkspace(hostAWorkspace2);
    expect(commandFixture.events).toEqual(["dismiss-keyboard", "close-sidebar:21"]);
    expect(fixture.prepared).toEqual([hostAWorkspace2]);
    expect(fixture.controller.getSnapshot()).toBeNull();
    expect(fixture.navigated).toEqual([]);
    expect(fixture.released).toEqual([hostAWorkspace2]);

    commandFixture.command.openWorkspace(hostAWorkspace1);
    expect(commandFixture.events).toEqual([
      "dismiss-keyboard",
      "close-sidebar:21",
      "dismiss-keyboard",
      "close-sidebar:22",
    ]);
    expect(fixture.controller.getSnapshot()).toBeNull();

    commandFixture.setSettledPanel({ target: "agent", revision: 22 });
    commandFixture.command.openWorkspace(hostBWorkspace1);
    expect(commandFixture.directNavigations).toEqual([hostBWorkspace1]);
    expect(fixture.navigated).toEqual([]);

    commandFixture.setSettledPanel({ target: "agent-list", revision: 22 });
    commandFixture.setCompactNative(false);
    commandFixture.command.openWorkspace(hostBWorkspace1);
    expect(commandFixture.directNavigations).toEqual([hostBWorkspace1, hostBWorkspace1]);

    commandFixture.setCompactNative(true);
    commandFixture.setFocusedWorkspace(null);
    commandFixture.command.openWorkspace(hostAWorkspace2);
    expect(commandFixture.directNavigations).toEqual([
      hostBWorkspace1,
      hostBWorkspace1,
      hostAWorkspace2,
    ]);

    commandFixture.command.openWorkspace({ serverId: "", workspaceId: "ignored" });
    expect(commandFixture.directNavigations).toEqual([
      hostBWorkspace1,
      hostBWorkspace1,
      hostAWorkspace2,
    ]);
  });
});
