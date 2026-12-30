import { describe, expect, it } from "vitest";
import { FilePanelChoiceModel } from "./model";
import type { FilePanelCandidate } from "../resolve";

const builtin: FilePanelCandidate = {
  id: "builtin:source",
  builtin: true,
  files: "all",
  fileKind: "text",
};
const plugin: FilePanelCandidate = {
  id: "plugin:notes/markdown",
  builtin: false,
  files: { extensions: ["md"] },
};

function resolution(panel: FilePanelCandidate = plugin) {
  return {
    panel,
    candidates: [builtin, plugin],
    selectorKey: "ext:md",
    associatedPanelId: null,
  };
}

describe("FilePanelChoiceModel boundary transitions", () => {
  it("opens the built-in panel when a line target arrives before file resolution", () => {
    const model = new FilePanelChoiceModel<FilePanelCandidate>({ remember() {} });

    model.observe({
      targetKey: "/repo:README.md",
      resolution: null,
      presentable: true,
      lineNavigation: 12,
    });
    expect(model.getSnapshot().chosenPanelId).toBeNull();

    model.observe({
      targetKey: "/repo:README.md",
      resolution: resolution(),
      presentable: true,
      lineNavigation: 12,
    });

    expect(model.getSnapshot()).toMatchObject({
      chosenPanelId: builtin.id,
      picker: null,
      openWith: { activePanelId: plugin.id },
    });
  });

  it("notifies subscribers only when a choice state changes and unregisters cleanly", () => {
    const model = new FilePanelChoiceModel<FilePanelCandidate>({ remember() {} });
    let notifications = 0;
    const unsubscribe = model.subscribe(() => {
      notifications += 1;
    });

    model.observe({
      targetKey: "/repo:README.md",
      resolution: resolution(),
      presentable: true,
      lineNavigation: null,
    });
    const afterObserve = notifications;
    model.selectInPicker("missing-panel");
    expect(notifications).toBe(afterObserve + 1);

    unsubscribe();
    model.dismissPicker();
    expect(notifications).toBe(afterObserve + 1);
  });
});
