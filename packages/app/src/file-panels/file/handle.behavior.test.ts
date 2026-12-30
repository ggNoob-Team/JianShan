import { PluginFileConflictError } from "@getpaseo/plugin/client";
import { describe, expect, it } from "vitest";
import { FileHandle } from "./handle";
import { InMemoryFileSession } from "./testing";

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function openFile(content = "first\n") {
  const session = new InMemoryFileSession();
  session.put("notes.md", content);
  const handle = new FileHandle(session, { cwd: "/repo", path: "notes.md" }, "/repo/notes.md");
  handle.setObserving(true);
  await settle();
  return { session, handle, file: handle.file };
}

describe("FileHandle with an in-memory file session", () => {
  it("exposes a ready file and keeps its watcher free of self-generated changes", async () => {
    const { session, handle, file } = await openFile("first\n");
    const events: string[] = [];
    file.watch((event) => events.push(event.type));

    expect(handle.getSnapshot()).toMatchObject({
      status: "ready",
      kind: "text",
      size: 6,
      revision: "1",
    });
    expect(await file.readText()).toBe("first\n");

    await file.writeText("second\n");

    expect(session.text("notes.md")).toBe("second\n");
    expect(file.size).toBe(7);
    expect(events).toEqual([]);
  });

  it("reports an external edit once and rejects a stale write until forced", async () => {
    const { session, file } = await openFile();
    await file.readText();
    const events: string[] = [];
    file.watch((event) => events.push(event.type));

    session.put("notes.md", "external\n");
    await expect(file.writeText("mine\n")).rejects.toBeInstanceOf(PluginFileConflictError);
    expect(session.text("notes.md")).toBe("external\n");
    expect(events).toEqual(["changed"]);

    await file.writeText("mine\n", { force: true });

    expect(session.text("notes.md")).toBe("mine\n");
    expect(file.size).toBe(5);
    expect(events).toEqual(["changed"]);
  });

  it("uses one preview URL per version and releases it when the handle closes", async () => {
    const { session, handle, file } = await openFile();

    const first = await file.url();
    expect(await file.url()).toBe(first);
    session.put("notes.md", "changed\n");
    const second = await file.url();

    expect(second).not.toBe(first);
    expect(session.createdUrls).toEqual([first, second]);
    expect(session.releasedUrls).toEqual([first]);

    handle.dispose();
    expect(session.releasedUrls).toEqual([first, second]);
  });
});
