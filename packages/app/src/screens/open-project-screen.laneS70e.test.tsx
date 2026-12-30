/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string; label: string }>,
  lastErrors: new Map<string, string>(),
  importOpen: vi.fn(),
  openProject: vi.fn(),
  openDesktopAgentList: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-native", () => ({
  Pressable: ({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children, accessibilityRole }: { children?: ReactNode; accessibilityRole?: string }) => (
    <span role={accessibilityRole}>{children}</span>
  ),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  useUnistyles: () => ({ theme: { colors: { foreground: "#fff", foregroundMuted: "#aaa" } } }),
}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("lucide-react-native", () => {
  const Icon = () => <span />;
  return { FolderOpen: Icon, Inbox: Icon, Plug: Icon, Smartphone: Icon };
});
vi.mock("@/components/icons/paseo-logo", () => ({
  PaseoLogo: () => <span data-testid="paseo-logo" />,
}));
vi.mock("@/components/community-links", () => ({
  CommunityLinks: () => <div data-testid="community-links" />,
}));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => <header /> }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => state.hosts,
  useHostRuntimeLastError: (serverId: string) => state.lastErrors.get(serverId) ?? null,
}));
vi.mock("@/hooks/use-open-add-project", () => ({ useOpenAddProject: () => state.openProject }));
vi.mock("@/hooks/use-import-session", () => ({
  useImportSession: () => ({
    open: state.importOpen,
    sheet: <div data-testid="import-session-sheet" />,
  }),
}));
vi.mock("@/hosts/host-chooser", () => ({ useHostChooser: () => vi.fn() }));
vi.mock("@/stores/panel-store", () => ({
  usePanelStore: (selector: (value: unknown) => unknown) =>
    selector({ openDesktopAgentList: state.openDesktopAgentList }),
}));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => true,
  HEADER_INNER_HEIGHT: 48,
  HEADER_INNER_HEIGHT_MOBILE: 48,
  HEADER_TOP_PADDING_MOBILE: 0,
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useLocalDaemonServerId: () => null }));
vi.mock("@/desktop/components/pair-device-modal", () => ({ PairDeviceModal: () => null }));
vi.mock("@/utils/host-routes", () => ({ buildSettingsHostSectionRoute: () => "/settings" }));

vi.mock("expo-router", () => ({
  Redirect: ({ href }: { href: string }) => <div data-testid="redirect">{href}</div>,
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/utils/host-routes", () => ({ buildNewWorkspaceRoute: () => "/new-workspace" }));

import OpenProjectRoute from "@/app/open-project";

describe("OpenProjectScreen lane S workflow", () => {
  beforeEach(() => {
    state.hosts = [];
    state.lastErrors.clear();
    state.importOpen.mockReset();
    state.openProject.mockReset();
    state.openDesktopAgentList.mockReset();
  });

  afterEach(() => cleanup());

  it("redirects the legacy open-project route into new-workspace bootstrap", () => {
    render(<OpenProjectRoute />);
    expect(screen.getByTestId("redirect").textContent).toBe("/new-workspace");
  });
});
