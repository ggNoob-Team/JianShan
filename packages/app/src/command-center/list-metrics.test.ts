import { describe, expect, it } from "vitest";
import {
  COMMAND_CENTER_SECTION_GAP,
  getCommandCenterLineHeight,
  getCommandCenterListMetrics,
} from "./list-metrics";

describe("command center list metrics", () => {
  it("keeps title and subtitle rows additive around the shared inset", () => {
    const desktop = getCommandCenterListMetrics(14, false);
    const inset = (desktop.singleLineRow - getCommandCenterLineHeight("singleLine", 14)) / 2;

    expect(desktop.twoLineRow).toBe(
      inset +
        getCommandCenterLineHeight("title", 14) +
        getCommandCenterLineHeight("subtitle", 14) +
        inset,
    );
  });

  it("keeps compact single-line rows at the touch target height", () => {
    const compact = getCommandCenterListMetrics(14, true);
    const desktop = getCommandCenterListMetrics(14, false);
    expect(compact.singleLineRow).toBe(44);
    expect(compact.singleLineRow).toBeGreaterThan(desktop.singleLineRow);
  });

  it("uses the same section gap around labels and dividers", () => {
    const desktop = getCommandCenterListMetrics(14, false);
    expect(desktop.sectionTitle).toBe(
      COMMAND_CENTER_SECTION_GAP +
        getCommandCenterLineHeight("sectionLabel", 14) +
        COMMAND_CENTER_SECTION_GAP,
    );
    expect(desktop.sectionDivider).toBe(
      COMMAND_CENTER_SECTION_GAP + 1 + COMMAND_CENTER_SECTION_GAP,
    );
  });
});
