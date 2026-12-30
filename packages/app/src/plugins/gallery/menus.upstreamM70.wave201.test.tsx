// @vitest-environment jsdom

import React, { type ReactNode } from "react";
import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => ({
  config: { pluginsEnabled: true },
  supported: true,
  patch: vi.fn(async () => undefined),
  toast: vi.fn(),
  error: vi.fn(),
  external: vi.fn(async () => undefined),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-native", () => ({
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: (value: unknown) => value },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("lucide-react-native", () => new Proxy({}, { get: () => () => <span /> }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/contexts/toast-api-context", () => ({
  useToast: () => ({ show: fixtures.toast, error: fixtures.error, copied: vi.fn() }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: fixtures.config, patchConfig: fixtures.patch }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => fixtures.supported }));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => null }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: fixtures.external }));
vi.mock("@/plugins/execution-approval", () => ({
  pluginExecutionApprovals: {},
  usePluginExecutionDecision: () => ({ decision: null, toggle: () => {} }),
}));
vi.mock("./install-sheet", () => ({
  InstallPluginSheet: () => <div data-testid="install-sheet">install sheet</div>,
}));
vi.mock("./operations", () => ({
  usePluginOperation: () => undefined,
  updatePlugins: async () => {},
}));
vi.mock("@/data/query", () => ({
  useFetchQuery: () => ({ data: [], isFetching: false, refetch: vi.fn() }),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: () => null,
  SheetHeaderIconButton: () => null,
}));
vi.mock("@/components/ui/alert", () => ({
  Alert: ({ title }: { title: string }) => <div>{title}</div>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/icon-button-chrome", () => ({
  iconButtonChromeHang: () => ({}),
  useIconButtonChromeGlyphSize: () => 14,
  useIconButtonChromeStyle: () => ({}),
}));
vi.mock("@/components/ui/icon-color", () => ({
  foregroundIconColorMapping: {},
  mutedIconColorMapping: {},
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuTrigger: ({
    children,
    testID,
    onPress,
  }: {
    children?: ReactNode;
    testID?: string;
    onPress?: () => void;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
  DropdownMenuItem: ({
    children,
    onSelect,
    testID,
  }: {
    children?: ReactNode;
    onSelect?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onSelect}>
      {children}
    </button>
  ),
  DropdownMenuCheckboxItem: ({
    children,
    onToggle,
    testID,
  }: {
    children?: ReactNode;
    onToggle?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onToggle}>
      {children}
    </button>
  ),
}));

import { PluginGalleryMenu } from "./menus";

afterEach(() => {
  cleanup();
  fixtures.config = { pluginsEnabled: true };
  fixtures.supported = true;
  fixtures.patch.mockClear();
  fixtures.toast.mockClear();
  fixtures.error.mockClear();
  fixtures.external.mockClear();
});

describe("PluginGalleryMenu upstream behavior", () => {
  it("toggles all plugins on successfully and reports success", async () => {
    render(<PluginGalleryMenu serverId="server-1" />);
    fireEvent.click(screen.getByTestId("plugin-gallery-menu"));
    fireEvent.click(screen.getByText("settings.plugins.gallery.actions.turnOff"));

    expect(fixtures.patch).toHaveBeenCalledWith({ pluginsEnabled: false });
    await Promise.resolve();
    expect(fixtures.toast).toHaveBeenCalledWith("settings.plugins.feedback.globalDisabled", {
      variant: "success",
    });
  });

  it("keeps a failed global toggle actionable through the visible error feedback", async () => {
    const failure = new Error("config unavailable");
    fixtures.patch.mockRejectedValueOnce(failure);
    render(<PluginGalleryMenu serverId="server-1" />);
    fireEvent.click(screen.getByTestId("plugin-gallery-menu"));
    fireEvent.click(screen.getByText("settings.plugins.gallery.actions.turnOff"));

    await Promise.resolve();
    expect(fixtures.error).toHaveBeenCalledWith("config unavailable");
    expect(fixtures.toast).not.toHaveBeenCalledWith("settings.plugins.feedback.globalDisabled", {
      variant: "success",
    });
  });

  it("opens the source install sheet only when source installation is supported", () => {
    render(<PluginGalleryMenu serverId="server-1" />);
    fireEvent.click(screen.getByTestId("plugin-gallery-menu"));
    fireEvent.click(screen.getByText("settings.plugins.gallery.actions.installFromSource"));
    expect(screen.getByTestId("install-sheet").textContent).toBe("install sheet");
  });

  it("submits the plugin URL through the external-url boundary", () => {
    render(<PluginGalleryMenu serverId="server-1" />);
    fireEvent.click(screen.getByTestId("plugin-gallery-menu"));
    fireEvent.click(screen.getByText("settings.plugins.gallery.actions.submit"));
    expect(fixtures.external).toHaveBeenCalledWith(expect.stringContaining("submit-plugin.yml"));
  });
});
