import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { FileEditorModel, getFileConflictCallout, type FileEditorClock } from "./model";

class DeterministicClock implements FileEditorClock {
  private scheduledCount = 0;

  setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout> {
    this.scheduledCount += 1;
    return setTimeout(() => {
      this.scheduledCount -= 1;
      callback();
    }, delayMs);
  }

  clearTimeout(handle: ReturnType<typeof setTimeout>): void {
    clearTimeout(handle);
    this.scheduledCount = Math.max(0, this.scheduledCount - 1);
  }

  fire(): void {
    vi.advanceTimersByTime(800);
  }

  get scheduled(): boolean {
    return this.scheduledCount > 0;
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function openEditor(content = "first\n") {
  const session = new InMemoryFileSession();
  session.put("source.ts", content);
  const handle = new FileHandle(session, { cwd: "/repo", path: "source.ts" }, "/repo/source.ts");
  handle.setObserving(true);
  await flushMicrotasks();
  const clock = new DeterministicClock();
  const model = new FileEditorModel({ file: handle.file, clock });
  model.open();
  await flushMicrotasks();
  return { session, handle, model, clock };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("FileEditorModel recovery behavior", () => {
  test("keeps a failed save retryable and restores a clean snapshot after retry", async () => {
    const { session, model } = await openEditor();

    session.failNextWrite("disk full");
    model.edit("draft\n");
    await model.save();

    expect(model.getSnapshot()).toMatchObject({
      status: "error",
      content: "draft\n",
      modified: true,
      error: "disk full",
    });

    await model.save();

    expect(session.text("source.ts")).toBe("draft\n");
    expect(model.getSnapshot()).toMatchObject({
      status: "clean",
      content: "draft\n",
      modified: false,
      conflict: null,
      error: null,
    });
  });

  test("preserves local text while a deleted file enters the deleted conflict state", async () => {
    const { session, model, clock } = await openEditor();

    model.edit("local\n");
    session.remove("source.ts");
    await flushMicrotasks();

    expect(model.getSnapshot()).toMatchObject({
      status: "conflict",
      content: "local\n",
      modified: true,
      conflict: "deleted",
      error: null,
    });
    expect(getFileConflictCallout(model.getSnapshot())).toEqual({ kind: "deleted" });
    expect(clock.scheduled).toBe(false);
  });

  test("disposes an editor without delivering later disk changes or autosaving", async () => {
    const { session, model, clock } = await openEditor();
    let notifications = 0;
    model.subscribe(() => {
      notifications += 1;
    });

    model.edit("local\n");
    const notificationsBeforeDispose = notifications;
    model.dispose({ flush: false });
    clock.fire();
    session.put("source.ts", "external\n");
    await flushMicrotasks();

    expect(session.text("source.ts")).toBe("external\n");
    expect(model.getSnapshot()).toMatchObject({
      content: "local\n",
      status: "dirty",
      modified: true,
    });
    expect(notifications).toBe(notificationsBeforeDispose);
  });
});
