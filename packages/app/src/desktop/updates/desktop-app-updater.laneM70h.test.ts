import { describe, expect, it } from "vitest";
import { formatStatusText } from "./desktop-app-updater";
import type { DesktopAppUpdateCheckResult } from "./desktop-updates";

const emptyResult: DesktopAppUpdateCheckResult = {
  downloading: false,
  hasUpdate: false,
  readyToInstall: false,
  currentVersion: null,
  latestVersion: null,
  body: null,
  date: null,
  errorMessage: null,
};

function statusText(
  status: Parameters<typeof formatStatusText>[0]["status"],
  overrides: Partial<Parameters<typeof formatStatusText>[0]> = {},
): string {
  return formatStatusText({
    status,
    availableUpdate: null,
    installMessage: null,
    lastCheckedAt: null,
    formatVersion: (version) => `version:${version ?? "missing"}`,
    formatLastCheckedAt: (timestamp) => `checked:${timestamp}`,
    ...overrides,
  });
}

describe("desktop app updater status presentation", () => {
  it("renders transient and terminal statuses with their user-facing messages", () => {
    expect(statusText("idle")).toBe("Update status has not been checked yet.");
    expect(statusText("checking")).toBe("Checking for app updates...");
    expect(statusText("installing")).toBe("Installing app update...");
    expect(statusText("error")).toBe("Failed to update app.");
    expect(statusText("installed", { installMessage: "Restart Paseo to finish." })).toBe(
      "Restart Paseo to finish.",
    );
    expect(statusText("installed")).toBe("App update installed. Restart required.");
  });

  it("includes version and last-check details for pending and available updates", () => {
    const update = { ...emptyResult, hasUpdate: true, latestVersion: "2.4.0" };

    expect(statusText("pending", { availableUpdate: update })).toBe(
      "Update found: version:2.4.0. Downloading...",
    );
    expect(statusText("pending", { availableUpdate: update, lastCheckedAt: 42 })).toBe(
      "Update found: version:2.4.0. Downloading... Last checked at checked:42.",
    );
    expect(statusText("available", { availableUpdate: update })).toBe(
      "Update available: version:2.4.0",
    );
    expect(statusText("available", { availableUpdate: update, lastCheckedAt: 42 })).toBe(
      "Update available: version:2.4.0. Last checked at checked:42.",
    );
  });

  it("handles statuses without a known version and distinguishes checked state", () => {
    expect(statusText("pending")).toBe("We'll let you know when the update is ready.");
    expect(statusText("pending", { lastCheckedAt: 42 })).toBe(
      "We'll let you know when the update is ready. Last checked at checked:42.",
    );
    expect(statusText("available")).toBe("An app update is ready to install.");
    expect(statusText("available", { lastCheckedAt: 42 })).toBe(
      "An app update is ready to install. Last checked at checked:42.",
    );
    expect(statusText("up-to-date")).toBe("App is up to date.");
    expect(statusText("up-to-date", { lastCheckedAt: 42 })).toBe(
      "Up to date. Last checked at checked:42.",
    );
  });
});
