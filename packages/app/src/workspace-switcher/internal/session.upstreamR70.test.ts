import { describe, expect, it } from "vitest";
import { createWorkspaceSwitcherSession } from "./session";
import type { SwitcherWorkspaceCandidate } from "./candidates";

class Scheduler {
  callbacks = new Map<number, () => void>();
  next = 0;
  setTimeout = (callback: () => void) => {
    const id = ++this.next;
    this.callbacks.set(id, callback);
    return id;
  };
  clearTimeout = (id: number) => {
    this.callbacks.delete(id);
  };
  run(id: number) {
    const callback = this.callbacks.get(id);
    this.callbacks.delete(id);
    callback?.();
  }
}

function item(workspaceId: string): SwitcherWorkspaceCandidate {
  return {
    serverId: "host",
    workspaceId,
    workspaceKey: `host:${workspaceId}`,
    name: workspaceId,
    title: workspaceId,
    project: null,
    currentBranch: null,
    prHint: null,
    changeRequestNumber: null,
    activityAt: null,
    background: false,
    archivingAt: null,
  };
}

describe("workspace switcher session ownership", () => {
  it("replaces a pending hold timer when a new cycle arrives and commits the latest selection", () => {
    const scheduler = new Scheduler();
    const commits: string[] = [];
    const session = createWorkspaceSwitcherSession({
      scheduler,
      onCommit: (target) => commits.push(target.workspaceId),
    });
    const items = [item("one"), item("two"), item("three")];

    session.triggerCycle({
      delta: 1,
      releaseModifier: "Control",
      currentWorkspace: { serverId: "host", workspaceId: "one" },
      getItems: () => items,
    });
    const firstTimer = scheduler.next;
    session.triggerCycle({
      delta: 1,
      releaseModifier: "Control",
      currentWorkspace: { serverId: "host", workspaceId: "one" },
      getItems: () => items,
    });

    scheduler.run(firstTimer);
    expect(session.getSnapshot().phase).toBe("visible");
    expect(session.getSnapshot().selectedIndex).toBe(2);

    expect(session.commitSelected()).toBe(true);
    expect(commits).toEqual(["three"]);
    expect(session.getSnapshot().lastCloseReason).toBe("commit");
  });

  it("clears listeners and rejects invalid selection without changing a visible session", () => {
    const scheduler = new Scheduler();
    const session = createWorkspaceSwitcherSession({ scheduler, onCommit: () => undefined });
    let notifications = 0;
    const unsubscribe = session.subscribe(() => {
      notifications += 1;
    });
    session.openSticky({
      currentWorkspace: null,
      getItems: () => [item("one"), item("two")],
    });
    const before = notifications;

    expect(session.selectIndex(-1)).toBeUndefined();
    expect(session.selectIndex(99)).toBeUndefined();
    expect(session.getSnapshot().selectedIndex).toBe(0);
    expect(notifications).toBe(before);

    unsubscribe();
    session.cancel();
    expect(notifications).toBe(before);
    expect(session.getSnapshot().lastCloseReason).toBe("cancel");
  });
});
