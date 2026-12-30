/** @vitest-environment jsdom */

import React, { useCallback, type ReactNode } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const runtime = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string; label: string }>,
  connected: true,
  config: {
    mcp: { injectIntoAgents: true },
    browserTools: { enabled: false },
    appendSystemPrompt: "",
  },
  patchConfig: vi.fn(async () => undefined),
}));

vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: (values: Record<string, unknown>) => values.web ?? values.default,
  },
  Alert: { alert: vi.fn() },
  UIManager: {},
  NativeModules: {},
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => undefined }),
    isReduceMotionEnabled: async () => false,
  },
  Dimensions: { get: () => ({ width: 1024, height: 768 }) },
  Pressable: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  FlatList: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Image: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TextInput: () => <input />,
  StyleSheet: { create: () => ({}) },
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
      surface: {},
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

vi.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true }));
vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  GestureDetector: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TapGestureHandler: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  PanGestureHandler: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Gesture: { Tap: () => ({ onEnd: () => undefined }), Pan: () => ({ onUpdate: () => undefined }) },
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardAwareScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  KeyboardProvider: ({ children }: { children?: ReactNode }) => children,
  useKeyboardController: () => ({ dismiss: () => undefined, setInputMode: () => undefined }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => undefined },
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
  isHostRuntimeConnected: () => runtime.connected,
}));

vi.mock("@/agent-profiles", () => ({ AgentProfilesSection: () => null }));
vi.mock("@/agent-skills", () => ({ AgentSkillsSection: () => null }));
vi.mock("@/components/adaptive-modal-sheet", () => ({ AdaptiveModalSheet: () => null }));
vi.mock("@/components/page-layout", () => ({
  PageLayout: ({ children, title }: { children?: ReactNode; title?: string }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SettingsRow: ({ children, label }: { children?: ReactNode; label?: string }) => (
    <div>
      <span>{label}</span>
      {children}
    </div>
  ),
  SettingsCollapsibleRow: ({
    children,
    control,
    label,
  }: {
    children?: ReactNode;
    control?: ReactNode;
    label?: string;
  }) => (
    <div>
      <span>{label}</span>
      {control}
      {children}
    </div>
  ),
  SettingsSection: ({ children, title }: { children?: ReactNode; title?: string }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));
vi.mock("@/components/pair-link-modal", () => ({ PairLinkModal: () => null }));
vi.mock("@/hosts/add-host/internal/add-host-modal", () => ({ AddHostModal: () => null }));
vi.mock("@/hosts/add-host/internal/pair-scan-model", () => ({}));
vi.mock("@/hosts/add-host/internal/add-remote-ssh-host-modal", () => ({
  AddRemoteSshHostModal: () => null,
}));
vi.mock("@/hosts/add-host/internal/pair-link-modal", () => ({ PairLinkModal: () => null }));
vi.mock("@/components/settings-textarea", () => ({ SettingsTextAreaCard: () => null }));
vi.mock("@/components/ui/alert", () => ({ Alert: () => null }));
vi.mock("@/components/connection-failure-copy", () => ({ ConnectionFailureCopy: () => null }));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/components/ui/status-badge", () => ({ StatusBadge: () => null }));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    accessibilityLabel,
  }: {
    value: boolean;
    onValueChange?: (next: boolean) => void;
    accessibilityLabel?: string;
  }) => {
    const handleClick = useCallback(() => onValueChange?.(!value), [onValueChange, value]);
    return (
      <button
        type="button"
        aria-label={accessibilityLabel}
        aria-checked={value}
        onClick={handleClick}
      />
    );
  },
}));
vi.mock("@/screens/settings/terminal-profile-edit-modal", () => ({
  ProfileDraft: {},
  TerminalProfileEditModal: () => null,
}));
vi.mock("@/desktop/daemon/desktop-daemon-transport", () => ({
  defaultLocalDaemonTransportRpc: {},
}));
vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  startDesktopDaemon: vi.fn(),
  stopDesktopDaemon: vi.fn(),
}));
vi.mock("@/desktop/components/desktop-updates-section", () => ({
  LocalDaemonSection: () => null,
}));
vi.mock("@/desktop/hooks/use-daemon-status", () => ({ useDaemonStatus: () => null }));
vi.mock("@/desktop/settings/desktop-settings", () => ({ useDesktopSettings: () => ({}) }));
vi.mock("@/desktop/components/pair-device-modal", () => ({ PairDeviceModal: () => null }));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: runtime.config, patchConfig: runtime.patchConfig }),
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
vi.mock("@/screens/settings/remote-local-host-access-card", () => ({
  RemoteLocalHostAccessCard: () => null,
}));
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ title, children }: { title: string; children?: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));
vi.mock("@/stores/session-store", () => {
  const store = (selector: (state: unknown) => unknown) => selector({ sessions: {} });
  store.getState = () => ({ sessions: {} });
  return { useSessionStore: store };
});
vi.mock("@/styles/settings", () => ({ settingsStyles: { card: {}, row: {} } }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn() }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/desktop/updates/desktop-updates", () => ({ isVersionMismatch: () => false }));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => "1.0.0" }));
vi.mock("@/utils/daemons", () => ({
  formatConnectionStatus: (status: string) => status,
  getConnectionStatusTone: () => "muted",
}));
vi.mock("@/utils/latency", () => ({ formatLatency: () => "" }));
vi.mock("@/styles/theme", () => ({
  ICON_SIZE: { sm: 16 },
  BORDER_WIDTH: { 1: 1 },
  SPACING: { 4: 16 },
  ICON_STROKE_WIDTH: 2,
  FONT_SIZE: { base: 14, content: 16 },
}));
vi.mock("@/components/provider-icons", () => ({ useProviderIcon: () => () => null }));
vi.mock("./browser-tools-card", () => ({ BrowserToolsOptInCard: () => null }));
vi.mock("./daemon-lifecycle", () => ({
  restartDaemonFromSettings: vi.fn(),
  updateDaemonFromSettings: vi.fn(),
}));

import { HostToolsPage } from "./host-page";

function renderToolsPage(serverId: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <HostToolsPage serverId={serverId} />
    </QueryClientProvider>,
  );
}

function host(serverId = "host-a") {
  return { serverId, label: "Build host" };
}

describe("HostToolsPage lane S workflow", () => {
  beforeEach(() => {
    runtime.hosts = [host()];
    runtime.connected = true;
    runtime.config = {
      mcp: { injectIntoAgents: true },
      browserTools: { enabled: false },
      appendSystemPrompt: "",
    };
    runtime.patchConfig.mockReset();
    runtime.patchConfig.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows a not-found state without mounting host controls", () => {
    runtime.hosts = [];

    renderToolsPage("missing");

    expect(screen.getByText("settings.host.notFound")).not.toBeNull();
    expect(screen.queryByText("settings.hostSections.agents")).toBeNull();
  });

  it("persists the orchestration switch change for a connected host after the current public tools page mounts", async () => {
    renderToolsPage("host-a");

    const toggle = screen.getByRole("button", {
      name: "settings.host.orchestration.enableTools.accessibilityLabel",
    });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    toggle.click();

    await waitFor(() => {
      expect(runtime.patchConfig).toHaveBeenCalledWith({ mcp: { injectIntoAgents: false } });
    });
  });

  it("shows an actionable unavailable state while disconnected", () => {
    runtime.connected = false;

    renderToolsPage("host-a");

    expect(screen.getByText("settings.host.agents.unavailable")).not.toBeNull();
    expect(screen.queryByText("settings.hostSections.agents")).toBeNull();
  });
});
