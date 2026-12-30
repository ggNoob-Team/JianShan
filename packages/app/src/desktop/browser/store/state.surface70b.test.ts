import { describe, expect, it } from "vitest";
import {
  applyBrowserPatch,
  type BrowserIndexState,
  createBrowserRecord,
  createFixedBrowserViewport,
  normalizeBrowserIndexState,
  normalizeBrowserViewport,
  sanitizeBrowsersForPersist,
} from "./state";

function stateWith(record: ReturnType<typeof createBrowserRecord>): BrowserIndexState {
  return { browsersById: { [record.browserId]: record } };
}

describe("browser state persistence and recovery boundaries", () => {
  it("falls back to responsive when a persisted viewport is malformed", () => {
    expect(normalizeBrowserViewport({ mode: "fixed", width: 0, height: 480 })).toEqual({
      mode: "responsive",
    });
    expect(normalizeBrowserViewport({ mode: "fixed", width: "640", height: 480 })).toEqual({
      mode: "responsive",
    });
    expect(normalizeBrowserViewport({ mode: "unknown", width: 640, height: 480 })).toEqual({
      mode: "responsive",
    });
  });

  it("drops malformed persisted browser indexes instead of exposing partial records", () => {
    expect(normalizeBrowserIndexState(null)).toEqual({ browsersById: {} });
    expect(
      normalizeBrowserIndexState({ browsersById: { broken: { browserId: "broken" } } }),
    ).toEqual({
      browsersById: {},
    });
    expect(normalizeBrowserIndexState({ browsersById: [] })).toEqual({ browsersById: {} });
  });

  it("normalizes an invalid patch viewport and preserves the existing browser identity", () => {
    const initial = createBrowserRecord({
      browserId: "browser-1",
      initialUrl: "https://example.com",
      now: 10,
    });

    const next = applyBrowserPatch(stateWith(initial), " browser-1 ", {
      viewport: { mode: "fixed", width: -10, height: 0 },
      title: "Example",
    });

    expect(next.browsersById["browser-1"]).toEqual({
      ...initial,
      title: "Example",
      viewport: { mode: "responsive" },
    });
    expect(next.browsersById["browser-1"]?.browserId).toBe("browser-1");
    expect(next.browsersById["browser-1"]?.createdAt).toBe(10);
  });

  it("returns the original state when a viewport patch normalizes to the current viewport", () => {
    const initial = createBrowserRecord({
      browserId: "browser-1",
      initialUrl: "https://example.com",
      now: 10,
    });
    const state = stateWith(initial);

    expect(applyBrowserPatch(state, "browser-1", { viewport: { mode: "responsive" } })).toBe(state);
  });

  it("persists a detached record with transient navigation fields cleared", () => {
    const initial = createBrowserRecord({
      browserId: "browser-1",
      initialUrl: "https://example.com",
      now: 10,
    });
    const state = applyBrowserPatch(stateWith(initial), "browser-1", {
      isLoading: true,
      canGoBack: true,
      canGoForward: true,
      faviconUrl: "https://example.com/icon.png",
      lastError: "timed out",
      viewport: createFixedBrowserViewport(900.4, 700.4),
    });

    const persisted = sanitizeBrowsersForPersist(state);

    expect(persisted).not.toBe(state);
    expect(persisted.browsersById).not.toBe(state.browsersById);
    expect(persisted.browsersById["browser-1"]).toEqual({
      ...initial,
      isLoading: false,
      canGoBack: true,
      canGoForward: true,
      faviconUrl: "https://example.com/icon.png",
      lastError: null,
      viewport: { mode: "fixed", width: 900, height: 700 },
    });
  });
});
