/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string; label: string }>,
  connected: true,
}));

vi.mock("expo-router", () => ({ router: { push: vi.fn(), replace: vi.fn() } }));
vi.mock("expo-router/react-navigation", () => ({
  useFocusEffect: () => undefined,
  useIsFocused: () => true,
}));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Dimensions: { get: () => ({ width: 800, height: 600 }) },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => false,
    addEventListener: () => ({ remove: () => {} }),
  },
  NativeModules: {},
  Platform: {
    OS: "web",
    select: (options: { web?: unknown; default?: unknown }) => options.web ?? options.default,
  },
  Pressable: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  FlatList: () => null,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  StyleSheet: { create: () => ({}) },
  Animated: {
    View: "div",
    Text: "span",
    Value: class {
      constructor(public value: number) {}
    },
    createAnimatedComponent: (component: unknown) => component,
  },
}));
vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  GestureDetector: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Gesture: { Native: () => ({}) },
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardProvider: ({ children }: { children?: ReactNode }) => children,
  KeyboardAwareScrollView: "div",
  KeyboardAvoidingView: "div",
  useKeyboardController: () => ({}),
  useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }),
  useWindowDimensions: () => ({ width: 800, height: 600 }),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: "div", createAnimatedComponent: (component: unknown) => component },
  Keyframe: class {
    duration() {
      return this;
    }
    delay() {
      return this;
    }
  },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value }),
  withTiming: (value: unknown) => value,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  useUnistyles: () => ({
    theme: {
      colors: {
        foreground: "#fff",
        foregroundMuted: "#aaa",
        destructive: "#f00",
        statusDotSuccess: "#0f0",
        statusDotWarning: "#ff0",
        statusDotDanger: "#f00",
      },
      iconSize: { sm: 16 },
      spacing: { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24 },
      borderRadius: { full: 999 },
      fontSize: { base: 14, sm: 12 },
      fontWeight: { normal: "400" },
    },
  }),
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("lucide-react-native", () => {
  const Icon = () => <span />;
  return {
    ArrowDown: Icon,
    ArrowUp: Icon,
    ArrowUpToLine: Icon,
    ChevronRight: Icon,
    Globe: Icon,
    Monitor: Icon,
    Pencil: Icon,
    Plus: Icon,
    RotateCw: Icon,
    SquareTerminal: Icon,
    Trash2: Icon,
  };
});
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("@getpaseo/protocol/terminal-profiles", () => ({
  DEFAULT_TERMINAL_PROFILES: [],
  getTerminalProfileIcon: () => "terminal",
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => runtime.hosts,
  useHostRuntimeIsConnected: () => runtime.connected,
  useHostRuntimeSnapshot: () => null,
  useHostRuntimeClient: () => null,
  useHostMutations: () => ({}),
  getHostRuntimeStore: () => ({ getClient: () => null }),
}));
vi.mock("@/composer/agent-controls/control", () => ({ AgentControl: () => null }));
vi.mock("@/composer/agent-controls/layout-context", () => ({
  ComposerControlLayoutProvider: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/ui/floating-control", () => ({}));
vi.mock("@/components/ui/control-geometry", () => ({
  iconSizeFor: () => ({ touch: 16, pointer: 16 }),
  bySizing: (value: unknown) => value,
  mapLayout: (value: unknown, mapper: (value: unknown) => unknown) => mapper(value),
  TOUCH_TARGET: { touch: 44, pointer: 36 },
  CONTROL_HEIGHTS: { sm: { touch: 32, pointer: 28 } },
}));
vi.mock("@/components/ui/icon-button-chrome", () => ({ iconButtonChromeFrameStyle: () => ({}) }));
vi.mock("@/components/ui/pane-content-toolbar", () => ({
  PaneContentToolbar: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ToolbarButton: () => null,
  ToolbarControls: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/scroll-view", () => ({
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  FlatList: () => null,
}));
vi.mock("@/components/ui/overlay-scrollbar/use-overlay-flat-list-scrollbar", () => ({
  useOverlayFlatListScrollbar: () => ({ enabled: false, overlay: null }),
}));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  SettingsRow: ({
    children,
    label,
    testID,
  }: {
    children?: ReactNode;
    label: string;
    testID?: string;
  }) => (
    <div data-testid={testID}>
      <span>{label}</span>
      {children}
    </div>
  ),
  SettingsSection: ({ title, children }: { title: string; children?: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ title, children }: { title: string; children?: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));
vi.mock("@/hosts/host-badge", () => ({ HostBadge: () => null }));
vi.mock("@/hosts/host-icon-glyph", () => ({ HostIconGlyph: () => null }));
vi.mock("@/agent-profiles", () => ({ AgentProfilesSection: () => null }));
vi.mock("@/agent-skills", () => ({ AgentSkillsSection: () => null }));
vi.mock("@/components/adaptive-modal-sheet", () => ({ AdaptiveModalSheet: () => null }));
vi.mock("@/components/pair-link-modal", () => ({ PairLinkModal: () => null }));
vi.mock("@/utils/test-daemon-connection", () => ({}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/components/settings-textarea", () => ({ SettingsTextAreaCard: () => null }));
vi.mock("@/components/ui/alert", () => ({ Alert: () => null }));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/components/ui/status-badge", () => ({ StatusBadge: () => null }));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));
vi.mock("@/screens/settings/terminal-profile-edit-modal", () => ({
  ProfileDraft: {},
  TerminalProfileEditModal: () => null,
}));
vi.mock("@/desktop/daemon/desktop-daemon-transport", () => ({
  defaultLocalDaemonTransportRpc: {},
}));
vi.mock("@/desktop/daemon/local-daemon-transport-rpc", () => ({
  defaultLocalDaemonTransportRpc: {},
}));
vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  startDesktopDaemon: vi.fn(),
  stopDesktopDaemon: vi.fn(),
}));
vi.mock("@/desktop/components/desktop-updates-section", () => ({ LocalDaemonSection: () => null }));
vi.mock("@/desktop/hooks/use-daemon-status", () => ({ useDaemonStatus: () => null }));
vi.mock("@/desktop/settings/desktop-settings", () => ({ useDesktopSettings: () => ({}) }));
vi.mock("@/desktop/components/pair-device-modal", () => ({ PairDeviceModal: () => null }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: { metadataGeneration: { providers: [] } },
    patchConfig: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useIsLocalDaemon: () => false }));
vi.mock("@/runtime/host-client-identity", () => ({ formatHostClientIdentityLabel: () => null }));
vi.mock("@/runtime/use-host-client-identity", () => ({ useHostClientIdentity: () => null }));
vi.mock("@/screens/settings/providers-section", () => ({ ProvidersSection: () => null }));
vi.mock("@/usage", () => ({ HostUsageSection: () => null }));
vi.mock("@/screens/settings/host-appearance-section", () => ({
  HostAppearanceSection: () => null,
}));
vi.mock("@/screens/settings/host-client-role-section", () => ({
  HostClientRoleSection: () => null,
}));
vi.mock("@/screens/settings/metadata-generation-page", () => ({
  MetadataGenerationPage: () => null,
}));
vi.mock("@/screens/settings/remote-local-host-access-card", () => ({
  RemoteLocalHostAccessCard: () => null,
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: Object.assign(
    (selector: (state: unknown) => unknown) => selector({ sessions: {} }),
    { getState: () => ({ sessions: {} }) },
  ),
}));
vi.mock("@/styles/density", () => ({
  density: (value: unknown) => value,
  densityIconSize: () => 16,
  densityIconBox: () => ({}),
  ROW_HEIGHTS: { touch: 44, pointer: 36 },
  TIGHT_ROW_HEIGHTS: { touch: 44, pointer: 36 },
  MARKDOWN_BLOCK_GAP: { compact: 4, wide: 8 },
}));
vi.mock("@/styles/settings", () => ({ settingsStyles: { card: {}, row: {} } }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn() }));
vi.mock("@/desktop/updates/desktop-updates", () => ({ isVersionMismatch: () => false }));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => "1.0.0" }));
vi.mock("@/utils/daemons", () => ({
  formatConnectionStatus: (status: string) => status,
  getConnectionStatusTone: () => "muted",
}));
vi.mock("@/utils/latency", () => ({ formatLatency: () => "" }));
vi.mock("@/styles/theme", () => ({
  ICON_SIZE: { sm: 16, md: 16 },
  BORDER_WIDTH: { 1: 1 },
  SPACING: { 4: 16 },
  FONT_SIZE: { base: 14, content: 16 },
  iconSize: () => 16,
  iconSizeFor: () => 16,
}));
vi.mock("@/components/provider-icons", () => ({ useProviderIcon: () => () => null }));
vi.mock("./agent-tools-row", () => ({ HostAgentToolsRow: () => null }));
vi.mock("./browser-tools-card", () => ({ BrowserToolsOptInCard: () => null }));
vi.mock("./daemon-lifecycle", () => ({
  restartDaemonFromSettings: vi.fn(),
  updateDaemonFromSettings: vi.fn(),
}));

import { HostWorkspacesPage } from "./host-page";

function renderPage(serverId: string) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
        })
      }
    >
      <HostWorkspacesPage serverId={serverId} />
    </QueryClientProvider>,
  );
}

describe("HostWorkspacesPage settings flows", () => {
  beforeEach(() => {
    runtime.hosts = [{ serverId: "host-a", label: "Build host" }];
    runtime.connected = true;
  });
  afterEach(() => cleanup());

  it("shows the missing-host recovery state", () => {
    runtime.hosts = [];
    renderPage("missing");
    expect(screen.getByText("settings.host.notFound")).not.toBeNull();
    expect(screen.queryByText("settings.hostSections.workspaces")).toBeNull();
  });

  it("shows connected workspace settings and hides the offline message", () => {
    renderPage("host-a");
    expect(
      screen.getByRole("heading", { name: "settings.hostSections.workspaces" }),
    ).not.toBeNull();
    expect(screen.getByTestId("host-page-auto-archive-merged-workspaces-card")).not.toBeNull();
    expect(screen.queryByText("settings.host.workspaces.unavailable")).toBeNull();
  });

  it("shows the offline recovery message and no workspace controls", () => {
    runtime.connected = false;
    renderPage("host-a");
    expect(screen.getByText("settings.host.workspaces.unavailable")).not.toBeNull();
    expect(screen.queryByTestId("host-page-auto-archive-merged-workspaces-card")).toBeNull();
  });
});
