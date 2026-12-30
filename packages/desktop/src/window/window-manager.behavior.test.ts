import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { on: vi.fn(), removeListener: vi.fn(), setBadgeCount: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  clipboard: { writeText: vi.fn() },
  ipcMain: { handle: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
}));

import { getWindowBackgroundColor, readWindowChromeUpdate } from "./window-manager.js";

describe("desktop window state behavior", () => {
  it("maps the selected theme to the renderer background color", () => {
    expect(getWindowBackgroundColor("light")).toBe("#ffffff");
    expect(getWindowBackgroundColor("dark")).toBe("#181B1A");
  });

  it("drops unsafe chrome offsets while retaining valid partial updates", () => {
    expect(
      readWindowChromeUpdate({ backgroundColor: "transparent", trafficLightOffsetY: 10 }),
    ).toEqual({
      backgroundColor: "transparent",
      trafficLightOffsetY: 10,
    });
    expect(readWindowChromeUpdate({ trafficLightOffsetY: 10.01 })).toBeNull();
    expect(readWindowChromeUpdate({ trafficLightOffsetY: Number.POSITIVE_INFINITY })).toBeNull();
  });
});
