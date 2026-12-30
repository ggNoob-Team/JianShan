import { describe, expect, it } from "vitest";
import { windowTone } from "./tone";
import type { UsageWindow } from "./types";

function window(overrides: Partial<UsageWindow> = {}): UsageWindow {
  return { id: "weekly", label: "Weekly", usedPct: 0, ...overrides };
}

describe("usage window tone", () => {
  it("honors a source-provided tone over derived percentage thresholds", () => {
    expect(windowTone(window({ usedPct: 99, tone: "default" }))).toBe("default");
    expect(windowTone(window({ usedPct: 1, tone: "danger" }))).toBe("danger");
  });

  it("derives default, warning, and danger at the documented boundaries", () => {
    expect(windowTone(window({ usedPct: 69 }))).toBe("default");
    expect(windowTone(window({ usedPct: 70 }))).toBe("warning");
    expect(windowTone(window({ usedPct: 90 }))).toBe("warning");
    expect(windowTone(window({ usedPct: 91 }))).toBe("danger");
    expect(windowTone(window({ usedPct: null }))).toBe("default");
  });
});
