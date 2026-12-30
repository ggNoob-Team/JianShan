// @vitest-environment jsdom

import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

interface GalleryPlugin {
  id: string;
  name?: string;
  description?: string;
  error?: string | null;
}
interface GalleryFixtures {
  live: { data: GalleryPlugin[]; isLoading: boolean };
  listing: { data: undefined; isLoading: boolean; error: Error | null };
  directory: { data: undefined };
  catalog: string;
  connected: boolean;
  compact: boolean;
}

const fixtures = vi.hoisted<GalleryFixtures>(() => ({
  live: { data: [], isLoading: false },
  listing: { data: undefined, isLoading: false, error: null },
  directory: { data: undefined },
  catalog: "ready",
  connected: true,
  compact: false,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
  initReactI18next: { type: "3rdParty", init() {} },
  I18nextProvider: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("react-native", () => ({
  Image: () => <span />,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  useWindowDimensions: () => ({ width: 1200, height: 800 }),
  Platform: {
    OS: "web",
    select: (values: Record<string, unknown>) => values.web ?? values.default,
  },
  Dimensions: { get: () => ({ width: 1200, height: 800 }) },
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (value: unknown) =>
      typeof value === "function"
        ? value({
            colors: {
              palette: { red: { 300: "#f00" }, blue: { 300: "#00f" }, amber: { 500: "#ff0" } },
              surface0: "#000",
              surface1: "#111",
              surface2: "#222",
              border: "#333",
              foreground: "#fff",
              foregroundMuted: "#aaa",
              foregroundExtraMuted: "#777",
              statusDanger: "#f00",
              accent: "#0ff",
              statusSuccess: "#0f0",
              statusWarning: "#ff0",
            },
            spacing: {},
            fontSize: { sm: 12, base: 14, xl: 20 },
            fontWeight: { medium: "500" },
            fontFamily: { mono: "monospace" },
            borderRadius: { lg: 8 },
            borderWidth: { 1: 1 },
            opacity: { 50: 0.5 },
          })
        : value,
  },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("lucide-react-native/icons/download", () => ({ default: () => <span /> }));
vi.mock("@/components/settings", () => ({
  SettingsBackLink: ({ onPress }: { onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      back
    </button>
  ),
  SettingsCard: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SettingsSection: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/alert", () => ({
  Alert: ({ title, description }: { title: string; description?: string }) => (
    <div role="alert">
      {title}:{description}
    </div>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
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
}));
vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: ({ options }: { options: Array<{ label: string }> }) => (
    <div>
      {options.map((option) => (
        <span key={option.label}>{option.label}</span>
      ))}
    </div>
  ),
}));
vi.mock("@/components/ui/status-badge", () => ({
  StatusBadge: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("@/components/ui/switch", () => ({ Switch: () => <button type="button">switch</button> }));
vi.mock("@/components/attachment-lightbox", () => ({ AttachmentLightbox: () => null }));
vi.mock("@/components/markdown/parser-ready", () => ({ useMarkdownParserReady: () => true }));
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/page-layout", () => ({ PAGE_LAYOUT_WIDE_MAX_WIDTH: 1200 }));
vi.mock("@/contexts/toast-api-context", () => ({
  useToast: () => ({ show: () => {}, error: () => {}, copied: () => {} }),
}));
vi.mock("@/constants/layout", () => ({
  SETTINGS_DESKTOP_DETAIL_MIN_WIDTH: 600,
  SETTINGS_DESKTOP_SIDEBAR_WIDTH: 280,
  supportsDesktopPaneSplits: () => false,
  useIsCompactFormFactor: () => fixtures.compact,
}));
vi.mock("@/hooks/use-container-width", () => ({
  useContainerWidthBelow: () => ({ isBelow: false, onLayout: () => {} }),
}));
vi.mock("@/plugins/registry", () => ({
  useInstalledPlugin: () => null,
  usePluginCatalogStatus: () => fixtures.catalog,
  usePluginEvaluationError: () => undefined,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => false }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
  useHostRuntimeIsConnected: () => fixtures.connected,
  getHostRuntimeStore: () => ({
    getSnapshot: () => null,
    getHosts: () => [],
    subscribeAll: () => () => {},
    subscribeHostList: () => () => {},
  }),
}));
vi.mock("@/stores/draft-store", () => ({ useDraftStore: () => ({}) }));
vi.mock("@/plugins/execution-approval", () => ({
  pluginExecutionApprovals: {},
  usePluginExecutionDecision: () => null,
}));
vi.mock("./queries", () => ({
  useLivePluginList: () => fixtures.live,
  usePluginListing: () => fixtures.listing,
  usePluginDirectory: () => ({ query: fixtures.directory }),
  usePluginUpdates: () => ({ data: [] }),
}));
vi.mock("./actions", () => ({ usePluginActions: () => [] }));
vi.mock("./operations", () => ({
  updatePlugins: async () => {},
  usePluginOperation: () => undefined,
}));
vi.mock("./plugin-row", () => ({ AuthorAvatar: () => null, PluginTile: () => null }));
vi.mock("./plugin-scorecard", () => ({
  PluginScorecardTab: () => <div>scorecard</div>,
  ScorecardGlanceCard: () => null,
}));
vi.mock("./plugin-sidebar", () => ({ AuthorCard: () => null, DetailsCard: () => null }));
vi.mock("./plugin-updates", () => ({ PluginUpdatesTab: () => <div>updates</div> }));
vi.mock("./plugins-off-alert", () => ({ PluginsOffAlert: () => <div>off</div> }));
vi.mock("./related-plugins", () => ({ RelatedPluginsSection: () => null }));
vi.mock("./install-control", () => ({
  ListingInstallControl: ({ onInstall }: { onInstall: () => void }) => (
    <button type="button" onClick={onInstall}>
      install
    </button>
  ),
}));
vi.mock("./install-sheet", () => ({ InstallPluginSheet: () => <div>install sheet</div> }));
vi.mock("./menus", () => ({ PluginActionsMenu: () => null }));
vi.mock("./skeletons", () => ({
  PluginPageSkeleton: () => <div data-testid="plugin-page-skeleton">loading</div>,
  OverviewSkeleton: () => null,
  OverviewSkeletonBody: () => null,
}));
vi.mock("expo-router", () => ({
  router: { replace: vi.fn(), canGoBack: () => false, back: vi.fn() },
}));

import { PluginPage } from "./plugin-page";

const noOp = () => {};
const missingListingSubject = { kind: "listing" as const, listingId: "acme/missing" };
const loadingListingSubject = { kind: "listing" as const, listingId: "acme/loading" };
const installedSubject = { kind: "installed" as const, pluginId: "acme/plugin" };

afterEach(() => cleanup());

function renderPage(children: React.ReactElement) {
  return render(<QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>);
}

describe("PluginPage upstream gallery behavior", () => {
  it("shows loading while catalog data is pending, then shows a missing-surface recovery alert", () => {
    fixtures.live = { data: [], isLoading: true };
    const { rerender } = renderPage(
      <PluginPage serverId="server-1" subject={missingListingSubject} onBack={noOp} />,
    );
    expect(screen.getByTestId("plugin-page-skeleton").textContent).toBe("loading");

    fixtures.live = { data: [], isLoading: false };
    fixtures.listing = {
      data: undefined,
      isLoading: false,
      error: new Error("registry unavailable"),
    };
    rerender(<PluginPage serverId="server-1" subject={missingListingSubject} onBack={noOp} />);
    expect(screen.getByRole("alert").textContent).toContain("settings.plugins.gallery.missing");
  });

  it("renders an installed plugin settings surface when the catalog resolves it", () => {
    fixtures.live = {
      data: [{ id: "acme/plugin", name: "Plugin", description: "A plugin", error: null }],
      isLoading: false,
    };
    fixtures.listing = { data: undefined, isLoading: false, error: null };
    fixtures.catalog = "ready";
    renderPage(<PluginPage serverId="server-1" subject={installedSubject} onBack={noOp} />);
    expect(screen.getByText("A plugin").textContent).toBe("A plugin");
  });

  it("keeps the back action user-visible on the loading surface", () => {
    fixtures.live = { data: [], isLoading: true };
    const back = vi.fn();
    renderPage(<PluginPage serverId="server-1" subject={loadingListingSubject} onBack={back} />);
    fireEvent.click(screen.getByText("back"));
    expect(back).toHaveBeenCalledTimes(1);
  });
});
