/** @vitest-environment jsdom */

import React from "react";
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import type { WorkspaceScriptActions } from "@/screens/workspace/scripts/use-workspace-script-actions";
import { TunnelProvidersPage } from "@/screens/workspace/scripts/tunnel-picker-page";

interface MenuProps {
  load: { status: string; providers?: readonly { id: string }[]; message?: string };
  onRetry: () => void;
  onSelect: (id: string) => void;
  disabled?: boolean;
}

const menu = vi.hoisted(() => ({ latest: null as MenuProps | null }));

vi.mock("@/tunnels/provider-picker", () => ({
  TunnelProviderMenuItems: (props: typeof menu.latest) => {
    menu.latest = props;
    return React.createElement(
      "div",
      { "data-testid": "provider-menu" },
      React.createElement("span", { "data-testid": "provider-status" }, props?.load.status),
      React.createElement(
        "button",
        { type: "button", "data-testid": "provider-retry", onClick: props?.onRetry },
        "Retry",
      ),
      React.createElement(
        "button",
        {
          type: "button",
          "data-testid": "provider-select",
          onClick: () => props?.onSelect("cloudflared"),
        },
        "Select",
      ),
    );
  },
}));

function script(): WorkspaceDescriptor["scripts"][number] {
  return {
    scriptName: "web",
    type: "service",
    hostname: "127.0.0.1",
    port: 3000,
    proxyUrl: null,
    lifecycle: "running",
    health: "healthy",
    tunnel: null,
    exitCode: null,
    terminalId: null,
  };
}

function actions(overrides: Partial<WorkspaceScriptActions> = {}): WorkspaceScriptActions {
  return {
    serverId: "host-a",
    start: () => undefined,
    stop: () => undefined,
    restart: () => undefined,
    copyUrl: () => undefined,
    resolveLocalLink: () => null,
    isStartPending: false,
    isStopPending: false,
    supportsTunnels: true,
    tunnelProviders: [],
    tunnelProvidersStatus: "idle",
    tunnelProvidersError: null,
    loadTunnelProviders: vi.fn(),
    openTunnel: vi.fn(),
    closeTunnel: vi.fn(),
    isOpeningTunnel: () => false,
    isClosingTunnel: () => false,
    getTunnelError: () => null,
    getTunnelProviderLabel: (providerId) => providerId,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  menu.latest = null;
});

describe("workspace tunnel picker navigation", () => {
  it("loads providers for one host and forwards the selected provider to the workspace action", () => {
    const hostActions = actions({
      tunnelProvidersStatus: "ready",
      tunnelProviders: [
        {
          id: "cloudflared",
          pluginId: "cloudflared",
          label: "Cloudflared",
          availability: { status: "available" },
        },
      ],
    });
    render(React.createElement(TunnelProvidersPage, { script: script(), actions: hostActions }));
    expect(screen.getByTestId("provider-status").textContent).toBe("ready");
    expect(hostActions.loadTunnelProviders).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("provider-select"));
    expect(hostActions.openTunnel).toHaveBeenCalledWith(script(), "cloudflared");
  });

  it("keeps the retry path visible for a provider failure and disables selection while opening", () => {
    const retry = vi.fn();
    const failedActions = actions({
      tunnelProvidersStatus: "error",
      tunnelProvidersError: "provider unavailable",
      loadTunnelProviders: retry,
      isOpeningTunnel: () => true,
    });
    render(React.createElement(TunnelProvidersPage, { script: script(), actions: failedActions }));
    expect(screen.getByTestId("provider-status").textContent).toBe("error");
    fireEvent.click(screen.getByTestId("provider-retry"));
    expect(retry).toHaveBeenCalledTimes(2);
    expect(menu.latest?.disabled).toBe(true);
  });
});
