/** @vitest-environment jsdom */

import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markWorkspaceUnread } from "./mark-unread";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";

const runtime = vi.hoisted(() => ({
  client: null as { markWorkspaceUnread: ReturnType<typeof vi.fn> } | null,
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getClient: () => runtime.client }),
}));

const WORKSPACE_KEY = "host-a:workspace-1";
const initialStore = useWorkspaceLayoutStore.getState();

afterEach(() => {
  cleanup();
  useWorkspaceLayoutStore.setState(initialStore, true);
  runtime.client = null;
});

beforeEach(() => {
  runtime.client = { markWorkspaceUnread: vi.fn(async () => undefined) };
});

describe("workspace focus restoration navigation", () => {
  it("releases focused pane before marking unread and does not steal focus back after success", async () => {
    useWorkspaceLayoutStore.getState().openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "agent", agentId: "agent-1" },
      intent: "reveal",
    });

    await markWorkspaceUnread("host-a", "workspace-1");

    expect(runtime.client?.markWorkspaceUnread).toHaveBeenCalledWith("workspace-1");
    expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY]?.focusedPaneId).toBe(
      null,
    );
  });

  it("restores the original pane when marking unread fails", async () => {
    const failure = new Error("host rejected unread mark");
    runtime.client = {
      markWorkspaceUnread: vi.fn(async () => {
        throw failure;
      }),
    };
    useWorkspaceLayoutStore.getState().openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "agent", agentId: "agent-2" },
      intent: "reveal",
    });

    await expect(markWorkspaceUnread("host-a", "workspace-1")).rejects.toThrow(
      "host rejected unread mark",
    );
    expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY]?.focusedPaneId).toBe(
      "main",
    );
  });

  it("does not alter an existing layout when the host client is unavailable", async () => {
    runtime.client = null;
    useWorkspaceLayoutStore.getState().openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "agent", agentId: "agent-3" },
      intent: "reveal",
    });

    await expect(markWorkspaceUnread("host-a", "workspace-1")).rejects.toThrow(
      "Host is not connected",
    );
    expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY]?.focusedPaneId).toBe(
      "main",
    );
  });

  it("tracks independent restoration tokens and restores only after the final token is released", () => {
    useWorkspaceLayoutStore.getState().openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "agent", agentId: "agent-4" },
      intent: "reveal",
    });
    const store = useWorkspaceLayoutStore.getState();
    const first = store.unfocusPane(WORKSPACE_KEY);
    const second = store.unfocusPane(WORKSPACE_KEY);
    if (first === null || second === null) throw new Error("expected focus restoration tokens");
    expect(first).not.toBe(second);
    expect(
      useWorkspaceLayoutStore.getState().focusRestorationByWorkspace[WORKSPACE_KEY]?.tokens,
    ).toEqual([first, second]);

    store.restorePaneFocus(WORKSPACE_KEY, "missing-token");
    expect(
      useWorkspaceLayoutStore.getState().focusRestorationByWorkspace[WORKSPACE_KEY]?.tokens,
    ).toEqual([first, second]);
    store.restorePaneFocus(WORKSPACE_KEY, first);
    expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY]?.focusedPaneId).toBe(
      null,
    );
    store.restorePaneFocus(WORKSPACE_KEY, second);
    expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY]?.focusedPaneId).toBe(
      "main",
    );
  });
});
