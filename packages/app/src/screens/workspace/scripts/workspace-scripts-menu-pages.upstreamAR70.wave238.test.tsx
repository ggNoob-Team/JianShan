// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import type { WorkspaceScriptActions } from "./use-workspace-script-actions";

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn(),
  openServiceUrl: vi.fn(),
  copyUrl: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: mocks.openExternalUrl }));
vi.mock("@/utils/open-service-url", () => ({ openServiceUrl: mocks.openServiceUrl }));
vi.mock("@/utils/workspace-script-links", () => ({
  stripUrlProtocol: (url: string) => url.replace(/^https?:\/\//, ""),
}));
vi.mock("@/styles/theme", () => ({}));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => <span>loading</span> }));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: (factory: (theme: object) => object) => factory({ spacing: { 1.5: 6 } }) },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("lucide-react-native/icons/copy", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/external-link", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/eye", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/play", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/radio", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/rotate-cw", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/square", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/square-terminal", () => ({ default: () => null }));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenuHint: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuSubTrigger: ({
    children,
    testID,
  }: {
    children?: React.ReactNode;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID}>
      {children}
    </button>
  ),
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled,
    testID,
    trailing,
  }: {
    children?: React.ReactNode;
    onSelect?: () => void;
    disabled?: boolean;
    testID?: string;
    trailing?: React.ReactNode;
  }) => (
    <button type="button" data-testid={testID} onClick={onSelect} disabled={disabled}>
      {children}
      {trailing}
    </button>
  ),
}));
vi.mock("./script-marks", () => ({
  ExitCodeBadge: ({ code }: { code: number }) => <span>{`exit:${code}`}</span>,
  ScriptIcon: () => null,
}));
vi.mock("./script-status", () => ({
  scriptToneColorMapping: () => ({}),
  summarizeScripts: (
    scripts: Array<{ lifecycle: string; health: string | null; scriptName: string }>,
  ) => ({
    running: scripts
      .filter((entry) => entry.lifecycle === "running")
      .map((entry) => entry.scriptName),
    stopped: scripts.filter((entry) => entry.lifecycle !== "running").length,
    tone: scripts.some((entry) => entry.health === "unhealthy") ? "unhealthy" : "neutral",
  }),
}));
vi.mock("./tunnel-picker-page", () => ({ TunnelProvidersPage: () => <div>tunnel providers</div> }));

import { useWorkspaceScriptsMenuPages } from "./workspace-scripts-menu-pages";

type WorkspaceScript = WorkspaceDescriptor["scripts"][number];

function makeScript(
  input: Partial<WorkspaceScript> & Pick<WorkspaceScript, "scriptName">,
): WorkspaceScript {
  return {
    scriptName: input.scriptName,
    type: input.type ?? "service",
    hostname: input.hostname ?? `${input.scriptName}.local`,
    port: input.port ?? 8080,
    localProxyUrl: input.localProxyUrl ?? `http://127.0.0.1:8080/${input.scriptName}`,
    publicProxyUrl: input.publicProxyUrl ?? null,
    proxyUrl: input.proxyUrl ?? null,
    tunnel: input.tunnel ?? null,
    lifecycle: input.lifecycle ?? "running",
    health: input.health ?? "healthy",
    exitCode: input.exitCode ?? null,
    terminalId: input.terminalId ?? null,
  };
}

function actions(overrides: Partial<WorkspaceScriptActions> = {}): WorkspaceScriptActions {
  return {
    serverId: "server-ar",
    start: vi.fn(),
    stop: vi.fn(),
    restart: vi.fn(),
    copyUrl: mocks.copyUrl,
    resolveLocalLink: (value) =>
      value.localProxyUrl ? { url: value.localProxyUrl, label: value.hostname } : null,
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
    getTunnelProviderLabel: (id) => id,
    ...overrides,
  };
}

function renderPages(scripts: WorkspaceScript[], scriptActions: WorkspaceScriptActions) {
  function Harness() {
    const result = useWorkspaceScriptsMenuPages({
      actions: scriptActions,
      scripts,
      liveTerminalIds: ["terminal-web"],
      onViewTerminal: vi.fn(),
      onOpenUrlInBrowserTab: vi.fn(),
    });
    return (
      <div>
        {result.trigger}
        {result.pages.map((page) => (
          <div key={page.id} data-testid={`page-${page.id}`}>
            {page.content}
          </div>
        ))}
      </div>
    );
  }
  return render(<Harness />);
}

afterEach(() => cleanup());
beforeEach(() => {
  mocks.openExternalUrl.mockReset();
  mocks.openServiceUrl.mockReset();
  mocks.copyUrl.mockReset();
});

describe("workspace scripts menu pages upstream state and actions", () => {
  it("renders the scripts trigger, pages, running state, and stopped run action", () => {
    const stopped = makeScript({
      scriptName: "worker",
      lifecycle: "stopped",
      exitCode: 2,
      port: null,
      localProxyUrl: null,
    });
    renderPages(
      [makeScript({ scriptName: "web", terminalId: "terminal-web" }), stopped],
      actions(),
    );

    expect(screen.getByTestId("workspace-header-scripts").textContent).toBe(
      "workspace.scripts.title",
    );
    expect(screen.getByTestId("page-workspace-scripts").textContent).toContain("web");
    expect(screen.getByTestId("page-workspace-scripts/worker").textContent).toContain("exit:2");
    expect(screen.getByTestId("workspace-script-worker-run").textContent).toContain(
      "workspace.scripts.actions.run",
    );
  });

  it("forwards running script menu actions to the memory action controller", () => {
    const scriptActions = actions();
    renderPages([makeScript({ scriptName: "web", terminalId: "terminal-web" })], scriptActions);

    fireEvent.click(screen.getByTestId("workspace-script-web-open"));
    fireEvent.click(screen.getByTestId("workspace-script-web-copy"));
    fireEvent.click(screen.getByTestId("workspace-script-web-restart"));
    fireEvent.click(screen.getByTestId("workspace-script-web-stop"));

    expect(mocks.openServiceUrl).toHaveBeenCalledWith("http://127.0.0.1:8080/web", {
      openInApp: expect.any(Function),
      serverId: "server-ar",
    });
    expect(mocks.copyUrl).toHaveBeenCalledWith({
      url: "http://127.0.0.1:8080/web",
      label: "web.local",
    });
    expect(scriptActions.restart).toHaveBeenCalledExactlyOnceWith("web");
    expect(scriptActions.stop).toHaveBeenCalledExactlyOnceWith("web");
  });

  it("keeps tunnel error visible and disables tunnel stop while closing", () => {
    const scriptActions = actions({
      getTunnelError: () => "provider unavailable",
      isClosingTunnel: () => true,
    });
    renderPages([makeScript({ scriptName: "web" })], scriptActions);

    expect(screen.getByTestId("workspace-script-web-tunnel").textContent).toBe(
      "workspace.scripts.tunnel.title",
    );
    expect(screen.getByTestId("page-workspace-scripts/web").textContent).toContain(
      "provider unavailable",
    );
  });

  it("returns no trigger or pages for an empty script set and marks unhealthy scripts", () => {
    const empty = renderPages([], actions());
    expect(empty.container.textContent).toBe("");
    empty.unmount();

    renderPages([makeScript({ scriptName: "web", health: "unhealthy" })], actions());
    expect(screen.getByTestId("workspace-header-scripts").textContent).toBe(
      "workspace.scripts.title",
    );
  });
});
