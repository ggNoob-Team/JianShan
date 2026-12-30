import { afterEach, describe, expect, it, vi } from "vitest";
import { openUrlInWorkspaceTab, registerWorkspaceUrlOpener } from "./url-opener";

describe("workspace URL opener", () => {
  afterEach(() => {
    registerWorkspaceUrlOpener({ workspaceKey: "cleanup", openUrl: () => false })();
  });

  it("returns false until a workspace is registered", () => {
    expect(openUrlInWorkspaceTab("https://example.test")).toBe(false);
  });

  it("routes URLs to the active workspace and unregisters only itself", () => {
    const openUrl = vi.fn(() => true);
    const dispose = registerWorkspaceUrlOpener({ workspaceKey: "server:workspace", openUrl });

    expect(openUrlInWorkspaceTab("https://example.test/file.ts")).toBe(true);
    expect(openUrl).toHaveBeenCalledWith("https://example.test/file.ts");
    dispose();
    expect(openUrlInWorkspaceTab("https://example.test/other.ts")).toBe(false);
  });

  it("keeps a newer registration active when an older one disposes", () => {
    const first = registerWorkspaceUrlOpener({ workspaceKey: "first", openUrl: () => true });
    const secondOpen = vi.fn(() => true);
    registerWorkspaceUrlOpener({ workspaceKey: "second", openUrl: secondOpen });

    first();
    expect(openUrlInWorkspaceTab("https://example.test")).toBe(true);
    expect(secondOpen).toHaveBeenCalledTimes(1);
  });

  it("turns opener failures into a handled false result", () => {
    registerWorkspaceUrlOpener({
      workspaceKey: "server:workspace",
      openUrl: () => {
        throw new Error("navigation failed");
      },
    });

    expect(openUrlInWorkspaceTab("https://example.test")).toBe(false);
  });
});
