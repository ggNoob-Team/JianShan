import { describe, expect, it, vi } from "vitest";
import { handleBrowserAutomationCommand } from "./ipc.js";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));

describe("browser automation IPC registration", () => {
  it("rejects renderer calls that do not originate from a host window", async () => {
    const response = await handleBrowserAutomationCommand({
      event: { sender: {} },
      rawRequest: { requestId: "ipc-no-host" },
      rawContext: { serverId: "server-a", uploadRoot: null },
    });

    expect(response).toEqual({
      requestId: "ipc-no-host",
      ok: false,
      error: {
        code: "browser_unsupported",
        message: "Browser automation requires a host window.",
      },
    });
  });
});
