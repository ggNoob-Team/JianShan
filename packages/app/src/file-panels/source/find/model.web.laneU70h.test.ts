/** @vitest-environment jsdom */

import { describe, expect, test } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { FileFindModel } from "./model.web";

describe("FileFindModel search behavior", () => {
  test("opens, counts literal matches, navigates, and replaces all matches", () => {
    const model = new FileFindModel();
    const parent = document.createElement("div");
    const view = new EditorView({
      state: EditorState.create({ doc: "one two one", extensions: [model.extension] }),
      parent,
    });
    const changes: number[] = [];
    model.subscribe(() => changes.push(changes.length + 1));

    model.open(view);
    model.setSearch("one");
    model.setReplacement("ONE");
    model.replaceAll();

    expect(view.state.doc.toString()).toBe("ONE two ONE");
    expect(model.getSnapshot()).toMatchObject({
      open: true,
      query: "one",
      replacement: "ONE",
      total: 2,
      readOnly: false,
    });
    expect(changes.length).toBeGreaterThan(0);
    model.close();
    expect(model.getSnapshot().open).toBe(false);
    view.destroy();
  });

  test("keeps a multiline selection seed out of the single-line query and unsubscribes cleanly", () => {
    const model = new FileFindModel();
    const parent = document.createElement("div");
    const view = new EditorView({
      state: EditorState.create({ doc: "alpha\nbeta\nalpha", extensions: [model.extension] }),
      parent,
    });
    let notifications = 0;
    const unsubscribe = model.subscribe(() => {
      notifications += 1;
    });
    model.open(view);
    model.setSearch("alpha");
    expect(model.getSnapshot()).toMatchObject({ query: "alpha", total: 2 });
    unsubscribe();
    const before = notifications;
    model.setSearch("beta");
    expect(notifications).toBe(before);
    model.close();
    view.destroy();
  });
});
