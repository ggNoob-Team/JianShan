import { describe, expect, test } from "vitest";
import { FilePanelChoiceModel, chosenPanelFor, type FilePanelChoiceSource } from "./model";
import type { FilePanelCandidate } from "../resolve";

const builtin: FilePanelCandidate = {
  id: "builtin:source",
  builtin: true,
  files: "all",
  fileKind: "text",
};
const markdown: FilePanelCandidate = {
  id: "plugin:markdown",
  builtin: false,
  files: { extensions: ["md"] },
};
const rich: FilePanelCandidate = {
  id: "plugin:rich",
  builtin: false,
  files: { extensions: ["md"] },
};

function source(
  targetKey: string,
  resolved: FilePanelChoiceSource<FilePanelCandidate>["resolution"],
  overrides: Partial<FilePanelChoiceSource<FilePanelCandidate>> = {},
): FilePanelChoiceSource<FilePanelCandidate> {
  return {
    targetKey,
    resolution: resolved,
    presentable: true,
    lineNavigation: null,
    ...overrides,
  };
}

function resolution(associatedPanelId: string | null = null) {
  return {
    panel: markdown,
    candidates: [builtin, markdown, rich],
    selectorKey: "ext:md",
    associatedPanelId,
  };
}

describe("official file panel choice behavior", () => {
  test("retargeting a tab clears the previous choice and starts a fresh picker", () => {
    const remembered: Array<{ key: string; panel: string | null }> = [];
    const model = new FilePanelChoiceModel<FilePanelCandidate>({
      remember: (key, panel) => remembered.push({ key, panel }),
    });

    model.observe(source("/repo/one.md", resolution()));
    expect(model.getSnapshot().picker?.selectedPanelId).toBe(markdown.id);
    model.selectInPicker(markdown.id);
    model.confirmPicker();
    expect(chosenPanelFor(model.getSnapshot(), "/repo/one.md")).toBe(markdown.id);

    model.observe(source("/repo/two.md", resolution()));
    expect(model.getSnapshot()).toMatchObject({
      targetKey: "/repo/two.md",
      chosenPanelId: null,
      picker: { selectedPanelId: markdown.id, remember: false },
    });
    expect(chosenPanelFor(model.getSnapshot(), "/repo/one.md")).toBeNull();
    expect(remembered).toEqual([]);
  });

  test("a line navigation arriving before resolution selects the built-in panel once", () => {
    const model = new FilePanelChoiceModel<FilePanelCandidate>({ remember: () => undefined });

    model.observe(source("/repo/notes.md", null, { lineNavigation: 42 }));
    expect(model.getSnapshot()).toMatchObject({
      targetKey: "/repo/notes.md",
      chosenPanelId: null,
      picker: null,
    });

    model.observe(source("/repo/notes.md", resolution(), { lineNavigation: 42 }));
    expect(model.getSnapshot()).toMatchObject({
      chosenPanelId: builtin.id,
      picker: null,
      activePanel: markdown,
    });
    model.observe(source("/repo/notes.md", resolution(), { lineNavigation: 42 }));
    expect(model.getSnapshot().chosenPanelId).toBe(builtin.id);
  });
});
