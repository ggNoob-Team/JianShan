/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string; label: string; connections: Array<{ type: string }> }>,
  connected: true,
  client: null as {
    restartServer: ReturnType<typeof vi.fn>;
    getDaemonStatus: ReturnType<typeof vi.fn>;
    getLastServerInfoMessage: ReturnType<typeof vi.fn>;
  } | null,
  restart: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock("expo-router/react-navigation", () => ({
  useIsFocused: () => true,
  useFocusEffect: () => undefined,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Alert: { alert: vi.fn() },
    Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
      <div data-testid={testID}>{children}</div>
    ),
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
    Platform: {
      OS: "web",
      select: <T,>(options: { web?: T; default?: T }) => options.web ?? options.default,
    },
    Dimensions: { get: () => ({ width: 800, height: 600 }) },
  };
});
vi.mock("react-native-reanimated", () => ({
  default: { View: "div", createAnimatedComponent: (component: unknown) => component },
  Keyframe: class {
    duration() {
      return this;
    }
  },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value }),
  withTiming: (value: unknown) => value,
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
  withUnistyles: (component: React.ComponentType<Record<string, unknown>>) => component,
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
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => state.hosts,
  useHostRuntimeIsConnected: () => state.connected,
  isHostRuntimeConnected: () => true,
  useHostRuntimeSnapshot: () => ({ lastError: "socket failed", connectionStatus: "online" }),
  useHostRuntimeClient: () => state.client,
  getHostRuntimeStore: () => ({
    getClient: () => state.client,
    getSnapshot: () => ({ connectionStatus: "online" }),
  }),
  useHostMutations: () => ({}),
}));
vi.mock("@/runtime/use-host-client-identity", () => ({ useHostClientIdentity: () => null }));
vi.mock("@/runtime/host-client-identity", () => ({ formatHostClientIdentityLabel: () => null }));
vi.mock("@/composer/agent-controls/control", () => ({ AgentControl: () => null }));
vi.mock("@/composer/agent-controls/layout-context", () => ({
  ComposerControlLayoutProvider: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/ui/control-geometry", () => ({
  iconSizeFor: () => ({ touch: 16, pointer: 16 }),
  bySizing: (value: unknown) => value,
  mapLayout: (value: unknown, mapper: (value: unknown) => unknown) => mapper(value),
  TOUCH_TARGET: { touch: 44, pointer: 36 },
  CONTROL_HEIGHTS: { sm: { touch: 32, pointer: 28 } },
}));
vi.mock("@/components/ui/icon-button-chrome", () => ({ iconButtonChromeFrameStyle: () => ({}) }));
vi.mock("@/styles/density", () => ({
  density: (value: unknown) => value,
  densityIconSize: () => 16,
  densityIconBox: () => ({}),
  densityIconProps: () => ({}),
  ROW_HEIGHTS: { touch: 44, pointer: 36 },
  TIGHT_ROW_HEIGHTS: { touch: 44, pointer: 36 },
  MARKDOWN_BLOCK_GAP: { compact: 4, wide: 8 },
}));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/hosts/host-badge", () => ({ HostBadge: () => null }));
vi.mock("@/hosts/host-icon-glyph", () => ({ HostIconGlyph: () => null }));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  SettingsRow: ({ children, label }: { children?: ReactNode; label?: string }) => (
    <div>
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
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/alert", () => ({
  Alert: ({
    title,
    description,
    testID,
  }: {
    title?: string;
    description?: string;
    testID?: string;
  }) => (
    <div role="alert" data-testid={testID}>
      {title}
      {description}
    </div>
  ),
}));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));
vi.mock("@/components/ui/status-badge", () => ({
  StatusBadge: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("@/agent-profiles", () => ({ AgentProfilesSection: () => null }));
vi.mock("@/agent-skills", () => ({ AgentSkillsSection: () => null }));
vi.mock("./agent-tools-row", () => ({ HostAgentToolsRow: () => null }));
vi.mock("./browser-tools-card", () => ({ BrowserToolsOptInCard: () => null }));
vi.mock("./daemon-lifecycle", () => ({
  restartDaemonFromSettings: (...args: unknown[]) => state.restart(...args),
  updateDaemonFromSettings: vi.fn(),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useIsLocalDaemon: () => false,
  useLocalDaemonServerId: () => null,
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config: { metadataGeneration: { providers: [] } },
    patchConfig: vi.fn(),
  }),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({ AdaptiveModalSheet: () => null }));
vi.mock("@/components/pair-link-modal", () => ({ PairLinkModal: () => null }));
vi.mock("@/desktop/daemon/desktop-daemon-transport", () => ({
  defaultLocalDaemonTransportRpc: {},
}));
vi.mock("@/desktop/daemon/local-daemon-transport-rpc", () => ({
  defaultLocalDaemonTransportRpc: {},
}));
vi.mock("@/utils/test-daemon-connection", () => ({}));
vi.mock("@/desktop/components/desktop-updates-section", () => ({ LocalDaemonSection: () => null }));
vi.mock("@/desktop/components/pair-device-modal", () => ({ PairDeviceModal: () => null }));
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
vi.mock("@/desktop/hooks/use-daemon-status", () => ({ useDaemonStatus: () => null }));
vi.mock("@/desktop/settings/desktop-settings", () => ({ useDesktopSettings: () => ({}) }));
vi.mock("@/screens/settings/metadata-generation-page", () => ({
  MetadataGenerationPage: () => null,
}));
vi.mock("@/screens/settings/host-appearance-section", () => ({
  HostAppearanceSection: () => null,
}));
vi.mock("@/screens/settings/host-client-role-section", () => ({
  HostClientRoleSection: () => null,
}));
vi.mock("@/screens/settings/remote-local-host-access-card", () => ({
  RemoteLocalHostAccessCard: () => null,
}));
vi.mock("@/screens/settings/providers-section", () => ({ ProvidersSection: () => null }));
vi.mock("@/usage", () => ({ HostUsageSection: () => null }));
vi.mock("@/components/settings-textarea", () => ({ SettingsTextAreaCard: () => null }));
vi.mock("@/screens/settings/terminal-profile-edit-modal", () => ({
  ProfileDraft: {},
  TerminalProfileEditModal: () => null,
}));
vi.mock("@/components/provider-icons", () => ({ useProviderIcon: () => () => null }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: Object.assign(
    (selector: (state: unknown) => unknown) => selector({ sessions: {} }),
    { getState: () => ({ sessions: {} }) },
  ),
}));
vi.mock("@/styles/settings", () => ({
  settingsStyles: { card: {}, row: {}, rowContent: {}, rowTitle: {}, rowHint: {} },
}));
vi.mock("@/styles/theme", () => ({
  ICON_SIZE: { sm: 16, md: 16 },
  BORDER_WIDTH: { 1: 1 },
  SPACING: { 4: 16 },
  FONT_SIZE: { base: 14, content: 16 },
}));
vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: (...args: unknown[]) => state.confirm(...args),
}));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => "1.0.0" }));
vi.mock("@/utils/daemons", () => ({
  formatConnectionStatus: (value: string) => value,
  getConnectionStatusTone: () => "muted",
}));
vi.mock("@/utils/latency", () => ({ formatLatency: () => "" }));

import { HostConnectionError, HostDaemonPage } from "./host-page";

describe("official host page management flows", () => {
  beforeEach(() => {
    state.hosts = [
      { serverId: "host-a", label: "Build host", connections: [{ type: "directTcp" }] },
    ];
    state.connected = true;
    state.client = {
      restartServer: vi.fn(async () => undefined),
      getDaemonStatus: vi.fn(async () => ({})),
      getLastServerInfoMessage: vi.fn(() => ({ serverId: "host-a", version: "1" })),
    };
    state.restart.mockReset();
    state.restart.mockRejectedValue(new Error("restart failed"));
    state.confirm.mockReset();
    state.confirm.mockResolvedValue(true);
  });
  afterEach(() => cleanup());

  it("renders a connection failure as visible recovery feedback", () => {
    render(<HostConnectionError serverId="host-a" />);
    expect(screen.getByTestId("host-connection-error")).not.toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("socket failed");
  });
  it("shows a missing-host state instead of management controls", () => {
    state.hosts = [];
    render(<HostDaemonPage serverId="missing" />);
    expect(screen.getByText("settings.host.notFound")).not.toBeNull();
    expect(screen.queryByTestId("host-page-restart-card")).toBeNull();
  });
  it("keeps restart disabled when the host is offline", () => {
    state.connected = false;
    render(<HostDaemonPage serverId="host-a" />);
    expect(screen.getByTestId("host-page-restart-button").hasAttribute("disabled")).toBe(true);
  });
  it("keeps a restart failure visible after the confirmation flow", async () => {
    render(<HostDaemonPage serverId="host-a" />);
    fireEvent.click(screen.getByTestId("host-page-restart-button"));
    await waitFor(() => expect(screen.getByTestId("host-page-restart-error")).not.toBeNull());
    expect(screen.getByTestId("host-page-restart-error").textContent).toContain("restart failed");
  });
});
