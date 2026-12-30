/** @vitest-environment jsdom */
import {
  Fragment,
  useCallback,
  useEffect,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Alert } from "react-native";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AndroidAppUpdateProvider } from "@/android/updates/android-app-update-provider";
import type { AndroidAppUpdateCheckResult } from "@/android/updates/android-app-update";
import type { PluginListItem } from "@getpaseo/protocol/messages";
import type { AdaptiveModalSheetProps } from "@/components/adaptive-modal-sheet";
import type { ComboboxProps } from "@/components/ui/combobox";
import type { UseDesktopAppUpdaterReturn } from "@/desktop/updates/use-desktop-app-updater";
import type { HostProfile } from "@/types/host-connection";
import type { AppLanguage } from "@/i18n/locales";
import type { SettingsView } from "@/navigation/settings-navigation";
import { defaultHostAppearance } from "@/hosts/appearance";
import { i18n } from "@/i18n/i18next";
import { settingsPresentation } from "@/navigation/settings-presentation/session";
import SettingsScreen from "./settings-screen";

void i18n;
const edge = vi.hoisted(() => ({
  router: {
    push: vi.fn(),
    replace: vi.fn(),
    dismissTo: vi.fn(),
    canDismiss: vi.fn(() => true),
    dismissAll: vi.fn(),
  },
  lastWorkspace: vi.fn(() => false),
  openSidebar: vi.fn(),
  layout: vi.fn(),
  onboarding: vi.fn(),
  changelog: vi.fn(),
  diagnostic: vi.fn(),
  enableDaemon: vi.fn(),
  removeHost: vi.fn<(id: string) => Promise<void>>(),
  addHost: vi.fn<(onAdded?: (id: string) => void) => void>(),
  refreshLatencies: vi.fn(),
  discard: vi.fn<() => Promise<boolean>>(),
  unsubscribeDirty: vi.fn(),
  preventRemove:
    vi.fn<
      (
        blocked: boolean,
        leave: (event: { data: { action: { type: string; source: string } } }) => void,
      ) => void
    >(),
  dispatch: vi.fn(),
  androidCheck:
    vi.fn<typeof import("@/android/updates/android-app-update").checkAndroidAppUpdate>(),
  androidDownload:
    vi.fn<typeof import("@/android/updates/android-app-update").openAndroidAppUpdate>(),
  retryLanguage: vi.fn(),
  update: vi.fn(),
  saveBypass: vi.fn<(enabled: boolean) => Promise<void>>(),
  initialize: vi.fn(async () => undefined),
  stop: vi.fn(),
  play: vi.fn<(source: string) => Promise<void>>(),
  check: vi.fn<UseDesktopAppUpdaterReturn["checkForUpdates"]>(),
  install: vi.fn<UseDesktopAppUpdaterReturn["installUpdate"]>(),
  confirm: vi.fn<typeof import("@/utils/confirm-dialog").confirmDialog>(),
  updateDesktop: vi.fn(),
  listPlugins: vi.fn<(serverId: string) => Promise<PluginListItem[]>>(),
}));
const { router } = edge;
function profile(serverId: string, label: string): HostProfile {
  return {
    serverId,
    label,
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [],
    preferredConnectionId: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}
const local = profile("local", "This Mac");
const remote = profile("remote 2", "Build machine");
const general: SettingsView = { kind: "section", section: "general" };
const about: SettingsView = { kind: "section", section: "about" };
const root: SettingsView = { kind: "root" };
const hostsView: SettingsView = { kind: "section", section: "hosts" };
const clientHost: SettingsView = { kind: "clientHost", serverId: remote.serverId };
const plugins: SettingsView = { kind: "host", serverId: remote.serverId, section: "plugins" };
interface Snapshot {
  compact: boolean;
  desktop: boolean;
  android: boolean;
  keyboard: boolean;
  loading: boolean;
  hosts: HostProfile[];
  online: boolean;
  enableDaemon: boolean;
  language: AppLanguage;
  bypass: boolean;
  disableUnsaved: boolean;
  channel: "stable" | "nightly";
  updater: UseDesktopAppUpdaterReturn;
}
let state: Snapshot;
let queryClient: QueryClient;

vi.mock("expo-router", () => ({
  router: edge.router,
  useRouter: () => edge.router,
  useNavigation: () => ({ dispatch: edge.dispatch }),
}));
vi.mock("expo-router/react-navigation", () => ({
  usePreventRemove: edge.preventRemove,
  useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToLastWorkspace: edge.lastWorkspace,
}));
vi.mock("@/stores/panel-store", () => ({
  usePanelStore: { getState: () => ({ showMobileAgentList: edge.openSidebar }) },
}));
vi.mock("@/keyboard", () => ({
  useHardwareKeyboardPresent: () => state.keyboard,
  useShortcutKeys: () => null,
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => state.compact,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardAwareScrollView: Container }));
vi.mock("@/components/desktop/titlebar-drag-surface", () => ({ TitlebarDragSurface: Container }));
vi.mock("@/utils/desktop-window", () => ({
  WindowChromeRegion: Container,
  WindowChromeSafeArea: () => null,
}));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));
vi.mock("@/components/headers/back-header", () => ({
  BackHeader: ({
    title,
    onBack,
    rightContent,
  }: ComponentProps<typeof import("@/components/headers/back-header").BackHeader>) => (
    <header>
      <button type="button" onClick={onBack}>
        Back
      </button>
      {title}
      {rightContent}
    </header>
  ),
}));
vi.mock("@/sidebar-nav", () => ({ builtinSidebarNavIcon: () => () => null }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: { language: state.language },
    isLoading: state.loading,
    updateSettings: edge.update,
  }),
  useSettings: () => ({ settings: { releaseChannel: state.channel }, updateSettings: edge.update }),
}));
vi.mock("@/i18n/provider", () => ({ retryLanguage: edge.retryLanguage }));
vi.mock("@/onboarding", () => ({ useOpenOnboarding: () => edge.onboarding }));
vi.mock("@/external-protocol", () => ({ getExternalProtocolApprovalsHandle: () => null }));
vi.mock("@/plugins/execution-approval", () => ({
  pluginExecutionApprovals: { setBypassEnabled: edge.saveBypass },
  usePluginExecutionApprovalBypass: () => state.bypass,
  usePluginExecutionBypassDisableUnsaved: () => state.disableUnsaved,
  usePluginExecutionDecision: () => null,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => state.hosts,
  useHostRuntimeSnapshot: () => ({ connectionStatus: state.online ? "online" : "offline" }),
  useHostRuntimeConnectionStatus: () => (state.online ? "online" : "offline"),
  useHostRuntimeIsConnected: () => state.online,
  useHostRuntimeClient: () => null,
  useHostMutations: () => ({ removeHost: edge.removeHost }),
  getHostRuntimeStore: () => ({ refreshActiveLatencies: edge.refreshLatencies }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (id: string, feature: string) =>
    feature === "pluginManagement" || (feature === "mcpServer" && id === remote.serverId),
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useLocalDaemonServerId: () => local.serverId,
  useIsLocalDaemon: (id: string) => id === local.serverId,
}));
vi.mock("@/hosts/add-host", () => ({
  useAddHost:
    ({ onAdded }: { onAdded?: (serverId: string) => void }) =>
    () =>
      edge.addHost(onAdded),
}));
vi.mock("@/hosts/host-status-icon", () => ({ HostStatusIcon: () => null }));
vi.mock("@/components/host-status-dot", () => ({ HostStatusDot: () => null }));
vi.mock("@/hosts/host-icon", () => ({
  HostIconGlyph: () => null,
  HostConnectionLine: () => null,
  HostLatencyLabel: () => null,
}));
vi.mock("@/hosts/host-icon-glyph", () => ({ HostIconGlyph: () => null }));
vi.mock("@/screens/settings/host-appearance-section", () => ({
  HostAppearanceSection: () => null,
}));
vi.mock("@/desktop/hooks/use-enable-built-in-daemon-option", () => ({
  useEnableBuiltInDaemonOption: () => ({ visible: state.enableDaemon, onPress: edge.enableDaemon }),
}));
vi.mock("@/desktop/hooks/use-daemon-status", () => ({ useDaemonStatus: () => ({ data: null }) }));
vi.mock("@/desktop/daemon/desktop-daemon", () => ({
  startDesktopDaemon: vi.fn(),
  stopDesktopDaemon: vi.fn(),
}));
vi.mock("@/desktop/host", () => ({ isElectronRuntime: () => state.desktop }));
vi.mock("@/desktop/electron/events", () => ({ listenToDesktopEvent: vi.fn() }));
vi.mock("@/desktop/electron/invoke", () => ({ invokeDesktopCommand: vi.fn() }));
vi.mock("@/desktop/updates/use-desktop-app-updater", () => ({
  useDesktopAppUpdater: () => state.updater,
}));
vi.mock("@/desktop/settings/desktop-settings", () => ({
  useDesktopSettings: () => ({
    settings: { updates: { mode: state.updater.updateMode } },
    isLoading: false,
    updateSettings: edge.updateDesktop,
  }),
}));
vi.mock("@/android/updates/android-app-update", () => ({
  shouldCheckAndroidAppUpdate: () => state.android,
  ANDROID_UPDATE_CHECK_INTERVAL_MS: 6 * 60 * 60 * 1000,
  checkAndroidAppUpdate: edge.androidCheck,
  resolveAndroidAppVersion: () => "1.2.3",
  openAndroidAppUpdate: edge.androidDownload,
}));
vi.mock("@/utils/app-version", () => ({
  resolveAppVersion: () => "1.2.3",
  formatNightlyBuildDetails: () => null,
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: edge.confirm }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/changelog", () => ({ openChangelog: edge.changelog }));
vi.mock("@/diagnostics/store", () => ({
  useAppDiagnosticStore: (select: (store: { open: () => void }) => unknown) =>
    select({ open: edge.diagnostic }),
}));
vi.mock("@/contexts/voice-context", () => ({
  useVoiceAudioEngineOptional: () => ({
    initialize: edge.initialize,
    stop: edge.stop,
    play: edge.play,
  }),
}));
vi.mock("@/voice/thinking-cue", () => ({ loadThinkingCue: async () => ({ source: "local-cue" }) }));

function Container({ children }: { children?: ReactNode }) {
  return children;
}
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: Container,
  TooltipTrigger: Container,
  TooltipContent: () => null,
}));
vi.mock("@/components/ui/pane-content-toolbar", () => ({ ToolbarButton: () => null }));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({ visible, header, children, testID }: AdaptiveModalSheetProps) =>
    visible ? (
      <div role="dialog" aria-label={header?.title} data-testid={testID}>
        {children}
      </div>
    ) : null,
}));
// Use the host picker's option renderers and selection logic without measuring a popup.
vi.mock("@/components/ui/combobox", () => ({
  useComboboxOptionRowAccessibilityProps: () => undefined,
  ComboboxTrailingAction: () => null,
  Combobox: ({ open, options, value, renderOption, onSelect, title }: ComboboxProps) =>
    open ? (
      <div role="dialog" aria-label={title}>
        {options.map((option) => (
          <Fragment key={option.id}>
            {renderOption?.({
              option,
              selected: option.id === value,
              active: false,
              onPress: () => onSelect(option.id),
            })}
          </Fragment>
        ))}
      </div>
    ) : null,
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <details>{children}</details>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <summary>{children}</summary>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div role="menu">{children}</div>,
  DropdownMenuItem: ({
    selected,
    onSelect,
    children,
  }: {
    selected: boolean;
    onSelect: () => void;
    children: ReactNode;
  }) => (
    <button type="button" role="menuitemradio" aria-checked={selected} onClick={onSelect}>
      {children}
    </button>
  ),
}));

// Keep the real gallery, installed list and search field. Only the host catalog
// and operations are offline; retries go through a per-render query client.
vi.mock("@/plugins/gallery", async () => ({
  ...(await import("@/plugins/gallery/gallery-page")),
  PluginGalleryMenu: () => null,
  PluginPage: ({
    subject,
    onBack,
  }: ComponentProps<typeof import("@/plugins/gallery").PluginPage>) => (
    <button type="button" onClick={onBack}>
      Back from {subject.kind === "installed" ? subject.pluginId : subject.listingId}
    </button>
  ),
}));
vi.mock("@/plugins/gallery/queries", () => ({
  useLivePluginList: (id: string) =>
    useQuery({
      queryKey: ["plugins", id],
      enabled: state.online,
      queryFn: () => edge.listPlugins(id),
    }),
  usePluginDirectory: () => ({ query: { data: undefined } }),
  usePluginUpdates: () => ({ data: [] }),
  usePrefetchPluginListing: () => vi.fn(),
}));
vi.mock("@/plugins/gallery/browse-tab", () => ({ BrowseTab: () => null }));
vi.mock("@/plugins/gallery/install-sheet", () => ({ InstallPluginSheet: () => null }));
vi.mock("@/plugins/gallery/plugins-off-alert", () => ({ PluginsOffAlert: () => null }));
vi.mock("@/plugins/gallery/actions", () => ({ usePluginActions: () => ({ pending: null }) }));
vi.mock("@/plugins/gallery/operations", () => ({
  usePluginOperation: () => null,
  updatePlugins: vi.fn(),
}));
vi.mock("@/plugins/gallery/skeletons", () => ({
  PluginRowsSkeleton: ({ testID }: { testID: string }) => (
    <div role="progressbar" data-testid={testID} />
  ),
}));
vi.mock("@/plugins/registry", () => ({
  useInstalledPlugins: () => [],
  usePluginEvaluationError: () => undefined,
}));
vi.mock("@/components/markdown/parser-ready", () => ({ preloadMarkdownParser: vi.fn() }));
vi.mock("@/contexts/toast-api-context", () => ({ useToast: () => ({ show: vi.fn() }) }));

vi.mock("@/screens/settings/host-page", () => ({
  HostConnectionError: () => null,
  HostProvidersPage: () => null,
  HostDaemonPage: () => null,
  HostAgentProfilesPage: ({
    onRegisterBeforeLeave,
    onBack,
  }: ComponentProps<typeof import("@/screens/settings/host-page").HostAgentProfilesPage>) => {
    const [dirty, setDirty] = useState(false);
    const edit = useCallback(() => setDirty(true), []);
    useEffect(() => {
      onRegisterBeforeLeave?.({
        isDirty: () => dirty,
        confirmDiscard: edge.discard,
        subscribeDirty: () => edge.unsubscribeDirty,
      });
      return () => onRegisterBeforeLeave?.(null);
    }, [dirty, onRegisterBeforeLeave]);
    return (
      <>
        <button type="button" onClick={edit}>
          {dirty ? "Unsaved profile" : "Edit profile"}
        </button>
        {onBack ? (
          <button type="button" onClick={onBack}>
            Back
          </button>
        ) : null}
      </>
    );
  },
}));
vi.mock("@/provider-settings", () => ({ ProviderDetailPage: () => null }));
vi.mock("@/screens/project-settings-screen", () => ({ default: () => null }));
vi.mock("@/screens/projects-screen", () => ({ default: () => null }));
vi.mock("@/screens/settings/voice/voice-page", () => ({ HostVoicePage: () => null }));
vi.mock("@/components/community-links", () => ({ CommunityLinks: () => null }));
vi.mock("@/devices", () => ({ PairDeviceHeaderAction: () => null }));
vi.mock("@/mcp-server", () => ({ McpServerSettings: () => null }));
vi.mock("@/screens/settings/appearance/appearance-section", () => ({
  AppearanceSection: () => null,
}));
vi.mock("@/screens/settings/sidebar/sidebar-nav-section", () => ({
  SidebarNavSection: () => null,
}));
vi.mock("@/screens/settings/general/quick-input-section", () => ({
  QuickInputSection: () => null,
}));
vi.mock("@/screens/settings/general/link-opening-section", () => ({
  LinkOpeningSection: () => null,
}));
vi.mock("@/screens/settings/general/sending-section", () => ({ SendingSection: () => null }));
vi.mock("@/screens/settings/terminal/terminal-section", () => ({ TerminalSection: () => null }));
vi.mock("@/screens/settings/chat/chat-section", () => ({ ChatSection: () => null }));
vi.mock("@/screens/settings/open-location/open-location-section", () => ({
  OpenLocationSection: () => null,
}));
vi.mock("@/screens/settings/files-section", () => ({ FilesSection: () => null }));
vi.mock("@/screens/settings/editor-section", () => ({ EditorSection: () => null }));
vi.mock("@/screens/settings/keyboard-shortcuts-section", () => ({
  KeyboardShortcutsSection: () => null,
}));
vi.mock("@/components/settings/notifications-section", () => ({
  NotificationsSection: () => null,
}));
vi.mock("@/desktop/browser/settings/browser-data-section", () => ({
  BrowserDataSection: () => null,
}));
vi.mock("@/desktop/components/local-admin-console-section", () => ({
  LocalAdminConsoleSection: () => null,
}));
vi.mock("@/desktop/components/local-admin-console-page", () => ({
  LocalAdminConsolePage: () => null,
}));
vi.mock("@/desktop/components/external-app-links-row", () => ({ ExternalAppLinksRow: () => null }));
vi.mock("@/desktop/components/integrations-section", () => ({ IntegrationsSection: () => null }));
vi.mock("@/desktop/components/desktop-permissions-section", () => ({
  DesktopPermissionsSection: () => null,
}));

function page(view: SettingsView) {
  return (
    <QueryClientProvider client={queryClient}>
      <SettingsScreen view={view} onContentLayout={edge.layout} />
    </QueryClientProvider>
  );
}
function button(name: string) {
  return screen.getByRole("button", { name });
}
function click(testID: string) {
  fireEvent.click(screen.getByTestId(testID));
}
async function press(name: string) {
  await act(async () => {
    fireEvent.click(button(name));
  });
}
function switchHost(id: string) {
  click("settings-host-picker");
  click(`settings-host-picker-item-${id}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  state = {
    compact: false,
    desktop: false,
    android: false,
    keyboard: false,
    loading: false,
    hosts: [remote, local],
    online: true,
    enableDaemon: false,
    language: "en",
    channel: "stable",
    bypass: false,
    disableUnsaved: false,
    updater: {
      isDesktopApp: true,
      updateMode: "notify",
      isLoadingSettings: false,
      status: "idle",
      statusText: "Waiting for a check",
      availableUpdate: null,
      downloadProgress: null,
      errorMessage: null,
      lastCheckedAt: null,
      isChecking: false,
      isInstalling: false,
      checkForUpdates: edge.check,
      installUpdate: edge.install,
    },
  };
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  settingsPresentation.store.setState(settingsPresentation.store.getInitialState());
});

describe("SettingsScreen", () => {
  it("leaves loading for the selected split pane, respects keyboard gating and returns to a workspace", () => {
    state.loading = true;
    const view = render(page(general));
    expect(screen.getByText("Loading settings...").textContent).toBe("Loading settings...");
    expect(screen.queryByTestId("settings-sidebar")).toBeNull();
    state.loading = false;
    view.rerender(page(general));
    expect(screen.queryByText("Loading settings...")).toBeNull();
    expect(screen.getByTestId("settings-detail-header-title").textContent).toBe("General");
    expect(screen.queryByTestId("settings-section-shortcuts")).toBeNull();
    expect(screen.queryByTestId("settings-section-admin")).toBeNull();
    click("settings-section-general");
    expect(router.replace).not.toHaveBeenCalled();
    state.keyboard = true;
    view.rerender(page(general));
    expect(screen.getByTestId("settings-section-shortcuts").textContent).toBe("Shortcuts");
    click("settings-section-about");
    expect(router.replace).toHaveBeenCalledExactlyOnceWith("/settings/about");
    view.rerender(page(about));
    expect(screen.getByTestId("settings-detail-header-title").textContent).toBe("About");
    expect(screen.getByText("v1.2.3").textContent).toBe("v1.2.3");
    expect(screen.queryByText("App language")).toBeNull();
    edge.lastWorkspace.mockReturnValueOnce(true);
    click("settings-back-to-workspace");
    expect(edge.lastWorkspace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
  });
  it("offers setup with no hosts, scopes compact sections to the chosen host, and backs out to the sidebar", () => {
    state.compact = true;
    state.hosts = [];
    state.enableDaemon = true;
    const view = render(page(root));
    expect(screen.queryByTestId("settings-host-picker")).toBeNull();
    expect(screen.queryByTestId("settings-host-section-providers")).toBeNull();
    click("settings-enable-built-in-daemon");
    expect(edge.enableDaemon).toHaveBeenCalledTimes(1);
    fireEvent.click(button("Back"));
    expect(router.dismissAll).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledExactlyOnceWith("/new");
    click("settings-add-host");
    expect(edge.addHost).toHaveBeenCalledTimes(1);
    const [added] = edge.addHost.mock.calls[0];
    if (!added) throw new Error("Missing pairing completion callback");
    act(() => added(local.serverId));
    expect(router.push).toHaveBeenCalledExactlyOnceWith("/settings/device-hosts/local");
    state.hosts = [remote, local];
    state.enableDaemon = false;
    view.rerender(page(root));
    expect(screen.getByTestId("settings-host-picker").textContent).toBe("This Mac");
    expect(screen.queryByTestId("settings-host-section-mcp-server")).toBeNull();
    switchHost(remote.serverId);
    expect(edge.refreshLatencies).toHaveBeenCalledExactlyOnceWith([
      local.serverId,
      remote.serverId,
    ]);
    expect(screen.getByTestId("settings-host-picker").textContent).toBe("Build machine");
    expect(router.push).toHaveBeenCalledTimes(1);
    click("settings-host-section-mcp-server");
    expect(router.push).toHaveBeenLastCalledWith("/settings/hosts/remote%202/mcp-server");
    fireEvent.click(button("Back"));
    expect(edge.openSidebar).toHaveBeenCalledTimes(1);
    expect(edge.lastWorkspace).toHaveBeenCalledTimes(1);
  });
  it("keeps a host section on switch, but returns nested project and provider details to the new host's list", () => {
    const providers: SettingsView = {
      kind: "host",
      section: "providers",
      serverId: remote.serverId,
    };
    const view = render(page(providers));
    expect(screen.getByTestId("settings-host-picker").textContent).toBe("Build machine");
    expect(screen.getByTestId("settings-detail-header-title").textContent).toBe("Providers");
    click("settings-host-section-providers");
    switchHost(remote.serverId);
    expect(router.replace).not.toHaveBeenCalled();
    switchHost(local.serverId);
    expect(router.replace).toHaveBeenCalledExactlyOnceWith("/settings/hosts/local/providers");
    view.rerender(page({ kind: "project", serverId: local.serverId, projectId: "api" }));
    expect(screen.queryByTestId("settings-detail-header-title")).toBeNull();
    switchHost(remote.serverId);
    expect(router.replace).toHaveBeenLastCalledWith("/settings/hosts/remote%202/projects");
    view.rerender(page({ kind: "provider", serverId: remote.serverId, providerId: "codex" }));
    switchHost(local.serverId);
    expect(router.replace).toHaveBeenCalledTimes(3);
    expect(router.replace).toHaveBeenLastCalledWith("/settings/hosts/local/providers");
    expect(router.push).not.toHaveBeenCalled();
  });
  it("recovers the host detail after discovery and requires confirmation before removing its saved connections", async () => {
    state.hosts = [local];
    const view = render(page(clientHost));
    expect(screen.getByText("Host not found").textContent).toBe("Host not found");
    click("client-host-detail-back");
    expect(router.replace).toHaveBeenCalledExactlyOnceWith("/settings/hosts");
    state.hosts = [remote, local];
    state.online = false;
    view.rerender(page(hostsView));
    fireEvent.click(button("Build machine, Offline"));
    expect(router.replace).toHaveBeenLastCalledWith("/settings/device-hosts/remote%202");
    view.rerender(page(clientHost));
    expect(screen.queryByText("Host not found")).toBeNull();
    expect(screen.getByTestId("client-host-detail-title").textContent).toBe("Build machine");
    click("host-page-remove-host-button");
    expect(screen.getByRole("dialog").textContent).toContain(
      "Remove Build machine? This will delete its saved connections.",
    );
    fireEvent.click(button("Cancel"));
    expect(edge.removeHost).not.toHaveBeenCalled();
    click("host-page-remove-host-button");
    const pending = Promise.withResolvers<void>();
    edge.removeHost.mockReturnValueOnce(pending.promise);
    click("remove-host-confirm");
    expect(edge.removeHost).toHaveBeenCalledExactlyOnceWith(remote.serverId);
    expect(router.replace).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(router.replace).toHaveBeenCalledTimes(3);
    expect(router.replace).toHaveBeenLastCalledWith("/settings/hosts");
  });
  it("guards dirty profile edits across section changes, resizing and compact back", async () => {
    const profiles: SettingsView = {
      kind: "host",
      serverId: local.serverId,
      section: "agent-profiles",
    };
    const view = render(page(profiles));
    fireEvent.click(button("Edit profile"));
    expect(edge.preventRemove.mock.lastCall?.[0]).toBe(true);
    edge.discard.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await press("General");
    expect(router.replace).not.toHaveBeenCalled();
    state.compact = true;
    view.rerender(page(profiles));
    expect(screen.queryByTestId("settings-sidebar")).toBeNull();
    expect(button("Unsaved profile").textContent).toBe("Unsaved profile");
    await press("Back");
    expect(edge.discard).toHaveBeenCalledTimes(2);
    expect(router.dismissTo).toHaveBeenCalledExactlyOnceWith("/settings");
    view.unmount();
    expect(edge.unsubscribeDirty).toHaveBeenCalledTimes(2);
  });
  it("vetoes a native back action while editing, dispatching the original action only after approval", async () => {
    state.compact = true;
    render(page({ kind: "host", section: "agent-profiles", serverId: remote.serverId }));
    fireEvent.click(button("Edit profile"));
    const registration = edge.preventRemove.mock.lastCall;
    if (!registration?.[0]) throw new Error("Expected a removal guard on the dirty editor");
    const [, beforeRemove] = registration;
    const action = { type: "GO_BACK", source: "profile-editor" };
    const answer = Promise.withResolvers<boolean>();
    edge.discard.mockResolvedValueOnce(false).mockReturnValueOnce(answer.promise);
    await act(async () => beforeRemove({ data: { action } }));
    expect(edge.dispatch).not.toHaveBeenCalled();
    beforeRemove({ data: { action } });
    expect(edge.discard).toHaveBeenCalledTimes(2);
    expect(edge.dispatch).not.toHaveBeenCalled();
    await act(async () => answer.resolve(true));
    expect(edge.dispatch).toHaveBeenCalledExactlyOnceWith(action);
    expect(router.dismissTo).not.toHaveBeenCalled();
  });
  it("retries an offline gallery, searches installed plugins and returns from the selected detail to that host", async () => {
    state.online = false;
    edge.listPlugins.mockRejectedValueOnce(new Error("Catalog busy")).mockResolvedValueOnce([
      {
        id: "notes",
        name: "Notebook",
        description: "Scratch pad",
        path: "/plugins/notes",
        enabled: true,
        status: "running",
      },
      {
        id: "clock",
        name: "Clock",
        description: "Show local time",
        path: "/plugins/clock",
        enabled: true,
        status: "running",
      },
    ]);
    const view = render(page(plugins));
    expect(screen.getByText("Plugin host is offline").textContent).toBe("Plugin host is offline");
    expect(screen.getByText("Reconnect to this host to manage its plugins.").textContent).toContain(
      "Reconnect to this host",
    );
    expect(edge.listPlugins).not.toHaveBeenCalled();
    state.online = true;
    view.rerender(page(plugins));
    expect((await screen.findByText("Catalog busy")).textContent).toBe("Catalog busy");
    expect(screen.queryByText("Plugin host is offline")).toBeNull();
    fireEvent.click(button("Retry"));
    expect((await screen.findByTestId("plugin-tab-installed")).textContent).toContain("Installed");
    await screen.findByTestId("plugin-row-notes");
    expect(edge.listPlugins).toHaveBeenCalledTimes(2);
    expect(edge.listPlugins).toHaveBeenLastCalledWith(remote.serverId);
    const search = screen.getByPlaceholderText("Search installed");
    fireEvent.change(search, { target: { value: "  SCRATCH " } });
    expect(screen.getByTestId("plugin-installed-list").textContent).toContain("Notebook");
    expect(screen.queryByTestId("plugin-row-clock")).toBeNull();
    fireEvent.change(search, { target: { value: "missing" } });
    expect(screen.getByText("No plugins match").textContent).toBe("No plugins match");
    fireEvent.click(button("Clear search"));
    expect(search).toHaveProperty("value", "");
    expect(screen.getByTestId("plugin-row-clock").textContent).toContain("Clock");
    click("plugin-row-clock");
    expect(router.push).toHaveBeenCalledExactlyOnceWith({
      pathname: "/settings/hosts/[serverId]/plugins/[pluginId]",
      params: { serverId: remote.serverId, pluginId: "clock" },
    });
    view.rerender(page({ kind: "plugin", serverId: remote.serverId, pluginId: "clock" }));
    fireEvent.click(button("Back from clock"));
    expect(router.dismissTo).toHaveBeenCalledExactlyOnceWith("/settings/hosts/remote%202/plugins");
  });
  it("retries the current language, changes language, and preserves confirmation and retry around plugin approval failures", async () => {
    const view = render(page(general));
    fireEvent.click(button("Show"));
    expect(edge.onboarding).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("English", { selector: "summary *" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "English" }));
    expect(edge.retryLanguage).toHaveBeenCalledExactlyOnceWith("en");
    expect(edge.update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Français - French" }));
    expect(edge.update).toHaveBeenCalledExactlyOnceWith({ language: "fr" });
    const label = "Run plugins without asking";
    const toggle = () => screen.getByRole("switch", { name: label });
    fireEvent.click(toggle());
    expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe(
      "Run plugins without asking?",
    );
    fireEvent.click(button("Cancel"));
    expect(edge.saveBypass).not.toHaveBeenCalled();
    edge.saveBypass.mockRejectedValueOnce(new Error("Disk full"));
    fireEvent.click(toggle());
    await press("Turn on");
    expect(edge.saveBypass).toHaveBeenCalledExactlyOnceWith(true);
    expect(screen.getByText("Unable to save").textContent).toBe("Unable to save");
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    const saving = Promise.withResolvers<void>();
    edge.saveBypass.mockReturnValueOnce(saving.promise);
    fireEvent.click(toggle());
    await press("Turn on");
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText("Unable to save")).toBeNull();
    state.bypass = true;
    view.rerender(page(general));
    await act(async () => saving.resolve());
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    edge.saveBypass.mockRejectedValueOnce(new Error("Could not persist revocation"));
    await act(async () => {
      fireEvent.click(toggle());
    });
    expect(edge.saveBypass).toHaveBeenNthCalledWith(3, false);
    expect(screen.queryByRole("dialog")).toBeNull();
    state.disableUnsaved = true;
    state.bypass = false;
    view.rerender(page(general));
    expect(screen.getByText("Unable to save").textContent).toBe("Unable to save");
    edge.saveBypass.mockResolvedValueOnce(undefined);
    await press("Retry");
    expect(edge.saveBypass).toHaveBeenCalledTimes(4);
    expect(edge.saveBypass).toHaveBeenLastCalledWith(false);
    state.disableUnsaved = false;
    view.rerender(page(general));
    expect(screen.queryByText("Unable to save")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
  it("shows audio playback errors in About and releases the playback lock on retry", async () => {
    const playback = Promise.withResolvers<void>();
    edge.play
      .mockRejectedValueOnce(new Error("Audio unavailable"))
      .mockReturnValueOnce(playback.promise);
    render(page(about));
    fireEvent.click(button("Run"));
    expect(edge.diagnostic).toHaveBeenCalledTimes(1);
    await press("Play test");
    expect(screen.getByText("Playback failed: Audio unavailable").textContent).toContain(
      "Audio unavailable",
    );
    await press("Play test");
    expect(screen.queryByText("Playback failed: Audio unavailable")).toBeNull();
    expect(button("Playing...").getAttribute("aria-disabled")).toBe("true");
    expect(edge.initialize).toHaveBeenCalledTimes(2);
    expect(edge.stop).toHaveBeenCalledBefore(edge.play);
    expect(edge.play).toHaveBeenLastCalledWith("local-cue");
    await act(async () => playback.resolve());
    edge.play.mockResolvedValueOnce(undefined);
    await press("Play test");
    expect(edge.play).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("button", { name: "Playing..." })).toBeNull();
  });
  it("blocks Android downloads until retry returns an update, then opens only the offered package", async () => {
    state.android = true;
    state.compact = true;
    const retry = Promise.withResolvers<AndroidAppUpdateCheckResult>();
    edge.androidCheck
      .mockRejectedValueOnce(new Error("Release manifest unavailable"))
      .mockReturnValueOnce(retry.promise);
    render(<AndroidAppUpdateProvider>{page(about)}</AndroidAppUpdateProvider>);
    expect((await screen.findByText("Release manifest unavailable")).textContent).toBe(
      "Release manifest unavailable",
    );
    expect(button("Download update").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Check"));
    expect(button("Checking...").getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByText("Release manifest unavailable")).toBeNull();
    expect(edge.androidCheck).toHaveBeenCalledTimes(2);
    expect(edge.androidCheck).toHaveBeenLastCalledWith({ currentVersion: "1.2.3" });
    expect(edge.androidDownload).not.toHaveBeenCalled();
    const downloadUrl = "https://updates.invalid/app.apk";
    const release = {
      currentVersion: "1.2.3",
      hasUpdate: true,
      latestVersion: "1.3.0",
      downloadUrl,
      sizeLabel: null,
      publishedAt: null,
      errorMessage: null,
    };
    await act(async () => retry.resolve(release));
    expect(screen.getByText("Android update available: v1.3.0.").textContent).toBe(
      "Android update available: v1.3.0.",
    );
    await press("Download update");
    expect(edge.androidDownload).toHaveBeenCalledExactlyOnceWith(downloadUrl);
    edge.androidCheck.mockResolvedValueOnce({
      ...release,
      hasUpdate: false,
      latestVersion: "1.2.3",
      downloadUrl: null,
    });
    await press("Check");
    expect(screen.getByText("The Android app is up to date.").textContent).toBe(
      "The Android app is up to date.",
    );
    expect(button("Download update").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Back"));
    expect(router.dismissTo).toHaveBeenCalledExactlyOnceWith("/settings");
  });
  it("requires confirmation for nightly and updates, showing download progress and the staged version", async () => {
    state.desktop = true;
    const view = render(page(about));
    expect(edge.check).toHaveBeenCalledExactlyOnceWith({ intent: "automatic", silent: true });
    expect(button("Update").getAttribute("aria-disabled")).toBe("true");
    await press("Check");
    expect(edge.check).toHaveBeenLastCalledWith();
    const channel = within(screen.getByTestId("settings-release-channel-control"));
    edge.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await act(async () => {
      fireEvent.click(channel.getByText("Nightly"));
    });
    expect(edge.update).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(channel.getByText("Nightly"));
    });
    expect(edge.update).toHaveBeenCalledExactlyOnceWith({ releaseChannel: "nightly" });
    state.channel = "nightly";
    view.rerender(page(about));
    expect(screen.getByTestId("settings-release-channel").textContent).toContain(
      "Built from main on days it changes",
    );
    fireEvent.click(within(screen.getByTestId("settings-about-update-mode")).getByText("Off"));
    expect(edge.updateDesktop).toHaveBeenCalledExactlyOnceWith({ updates: { mode: "off" } });
    const available = {
      hasUpdate: true,
      readyToInstall: false,
      downloading: false,
      currentVersion: "1.2.3",
      latestVersion: "1.3.0",
      body: null,
      date: null,
      errorMessage: null,
    };
    state.updater = {
      ...state.updater,
      updateMode: "off",
      status: "available",
      availableUpdate: available,
    };
    view.rerender(page(about));
    expect(edge.check).toHaveBeenCalledTimes(2);
    edge.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await press("Download v1.3.0");
    expect(edge.install).not.toHaveBeenCalled();
    expect(edge.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: "Download desktop update",
        confirmLabel: "Download & install",
      }),
    );
    await press("Download v1.3.0");
    expect(edge.install).toHaveBeenCalledTimes(1);
    state.updater = {
      ...state.updater,
      status: "pending",
      isInstalling: true,
      downloadProgress: {
        version: "1.3.0",
        percent: 37.7,
        total: 1000,
        transferred: 377,
        bytesPerSecond: 80,
      },
    };
    view.rerender(page(about));
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("38");
    expect(button("Downloading...").getAttribute("aria-disabled")).toBe("true");
    state.updater = {
      ...state.updater,
      status: "available",
      isInstalling: false,
      downloadProgress: null,
      availableUpdate: { ...available, readyToInstall: true },
    };
    view.rerender(page(about));
    expect(screen.queryByTestId("settings-about-update-progress")).toBeNull();
    expect(screen.getByText("Ready to install: v1.3.0").textContent).toBe(
      "Ready to install: v1.3.0",
    );
    edge.confirm.mockResolvedValueOnce(true);
    await press("Update to v1.3.0");
    expect(edge.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "Install desktop update", confirmLabel: "Install update" }),
    );
    expect(edge.install).toHaveBeenCalledTimes(2);
  });
  it("selects the newly paired host on desktop and dismisses its compact detail only after removal finishes", async () => {
    state.hosts = [local];
    const view = render(page(hostsView));
    click("client-hosts-add-row");
    expect(router.replace).not.toHaveBeenCalled();
    const [paired] = edge.addHost.mock.calls[0];
    if (!paired) throw new Error("Pairing must provide the selected host callback");
    state.hosts = [local, remote];
    act(() => paired(remote.serverId));
    expect(router.replace).toHaveBeenCalledExactlyOnceWith("/settings/device-hosts/remote%202");
    view.rerender(page(clientHost));
    expect(screen.getByTestId("settings-host-picker").textContent).toBe(remote.label);
    expect(screen.getByTestId("client-host-detail-title").textContent).toBe(remote.label);
    state.compact = true;
    view.rerender(page(clientHost));
    expect(screen.queryByTestId("settings-sidebar")).toBeNull();
    const removing = Promise.withResolvers<void>();
    edge.removeHost.mockReturnValueOnce(removing.promise);
    click("host-page-remove-host-button");
    expect(screen.getByRole("dialog").textContent).toContain("Remove Build machine?");
    click("remove-host-confirm");
    expect(screen.getByTestId("remove-host-confirm").getAttribute("aria-disabled")).toBe("true");
    expect(router.dismissTo).not.toHaveBeenCalled();
    expect(edge.removeHost).toHaveBeenCalledExactlyOnceWith(remote.serverId);
    await act(async () => removing.resolve());
    expect(router.dismissTo).toHaveBeenCalledExactlyOnceWith("/settings/hosts");
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
    state.hosts = [local];
    state.compact = false;
    view.rerender(page(hostsView));
    expect(screen.queryByTestId(`client-host-row-${remote.serverId}`)).toBeNull();
    expect(screen.getByTestId("settings-host-picker").textContent).toBe(local.label);
  });
  it("returns from a directory listing to its owning host's gallery rather than the last host selected", () => {
    const view = render(page(hostsView));
    expect(screen.getByTestId("settings-host-picker").textContent).toBe(local.label);
    view.rerender(
      page({ kind: "pluginListing", serverId: remote.serverId, listingId: "tools/clock" }),
    );
    expect(screen.getByTestId("settings-host-picker").textContent).toBe(remote.label);
    expect(screen.queryByTestId("settings-detail-header-title")).toBeNull();
    fireEvent.click(button("Back from tools/clock"));
    expect(router.dismissTo).toHaveBeenCalledExactlyOnceWith("/settings/hosts/remote%202/plugins");
    expect(router.replace).not.toHaveBeenCalled();
  });
  it("switches back to stable without prompting and retries a failed desktop update confirmation", async () => {
    state.desktop = true;
    state.channel = "nightly";
    state.updater = {
      ...state.updater,
      updateMode: "automatic",
      status: "available",
      availableUpdate: {
        hasUpdate: true,
        readyToInstall: false,
        downloading: false,
        currentVersion: "1.2.3",
        latestVersion: null,
        body: null,
        date: null,
        errorMessage: null,
      },
    };
    const alert = vi.spyOn(Alert, "alert").mockImplementation(() => undefined);
    try {
      const view = render(page(about));
      expect(screen.getByText("Check and download updates in the background").textContent).toBe(
        "Check and download updates in the background",
      );
      fireEvent.click(
        within(screen.getByTestId("settings-release-channel-control")).getByText("Stable"),
      );
      expect(edge.update).toHaveBeenCalledExactlyOnceWith({ releaseChannel: "stable" });
      expect(edge.confirm).not.toHaveBeenCalled();
      state.channel = "stable";
      view.rerender(page(about));
      expect(screen.queryByTestId("settings-release-channel-view-changes")).toBeNull();
      edge.confirm
        .mockRejectedValueOnce(new Error("Dialog host unavailable"))
        .mockResolvedValueOnce(true);
      await press("Download");
      expect(alert).toHaveBeenCalledExactlyOnceWith(
        "Error",
        "Unable to open the update confirmation dialog.",
      );
      expect(edge.install).not.toHaveBeenCalled();
      await press("Download");
      expect(edge.install).toHaveBeenCalledTimes(1);
      expect(edge.confirm).toHaveBeenCalledTimes(2);
      state.updater = { ...state.updater, status: "installing", isInstalling: true };
      view.rerender(page(about));
      expect(button("Installing...").getAttribute("aria-disabled")).toBe("true");
      expect(button("Check").getAttribute("aria-disabled")).toBe("true");
    } finally {
      alert.mockRestore();
    }
  });
});
