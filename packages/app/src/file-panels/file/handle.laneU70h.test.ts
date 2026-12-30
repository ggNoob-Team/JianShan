import { PluginFileConflictError, PluginFileDeletedError } from "@getpaseo/plugin/client";
import { describe, expect, test } from "vitest";
import { FileHandle } from "./handle";
import { InMemoryFileSession } from "./testing";

async function openFile(content = "first\n") {
  const session = new InMemoryFileSession();
  session.put("notes.md", content);
  const handle = new FileHandle(session, { cwd: "/repo", path: "notes.md" }, "/repo/notes.md");
  handle.setObserving(true);
  await Promise.resolve();
  await Promise.resolve();
  return { session, handle, file: handle.file };
}

describe("FileHandle recovery and lifecycle behavior", () => {
  test("retries a failed observation and restores the ready snapshot", async () => {
    const session = new InMemoryFileSession();
    const handle = new FileHandle(session, { cwd: "/repo", path: "notes.md" }, "/repo/notes.md");
    session.put("notes.md", "first\n");
    handle.setObserving(true);
    await Promise.resolve();
    await Promise.resolve();
    session.remove("notes.md");
    await Promise.resolve();
    await Promise.resolve();

    expect(handle.getSnapshot()).toMatchObject({ status: "ready", size: 6 });
    session.put("notes.md", "restored\n");
    handle.retry();
    await Promise.resolve();
    await Promise.resolve();

    expect(handle.getSnapshot()).toMatchObject({ status: "ready", size: 9 });
    expect(await handle.file.readText()).toBe("restored\n");
    handle.dispose();
  });

  test("holds queued writes until release and rejects them after disposal", async () => {
    const { handle, file, session } = await openFile();
    await file.readText();
    const release = handle.holdWrites();
    const write = file.writeText("held\n");
    await Promise.resolve();
    expect(session.text("notes.md")).toBe("first\n");

    release();
    await write;
    expect(session.text("notes.md")).toBe("held\n");

    handle.dispose();
    await expect(file.writeText("closed\n")).rejects.toThrow("The file tab was closed.");
  });

  test("preserves external content on normal conflict and force writes only after a current read", async () => {
    const { handle, file, session } = await openFile();
    await file.readText();
    session.put("notes.md", "external\n");

    await expect(file.writeText("mine\n")).rejects.toBeInstanceOf(PluginFileConflictError);
    expect(session.text("notes.md")).toBe("external\n");
    await file.writeText("mine\n", { force: true });
    expect(session.text("notes.md")).toBe("mine\n");

    session.remove("notes.md");
    await expect(file.writeText("again\n", { force: true })).rejects.toBeInstanceOf(
      PluginFileDeletedError,
    );
    handle.dispose();
  });
});
