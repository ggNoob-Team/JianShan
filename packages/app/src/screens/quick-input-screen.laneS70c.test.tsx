/** @vitest-environment jsdom */

import React, { forwardRef, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  navigateToAgent: vi.fn(),
  navigateToWorkspace: vi.fn(),
}));
const quickInput = vi.hoisted(() => ({
  sessions: [] as unknown[],
  isLoading: false,
  hosts: [{ serverId: "host-a", label: "Build host" }],
}));

vi.mock("expo-router", () => ({ router: navigation }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Platform: {
      OS: "web",
      select: <T,>(options: { web?: T; default?: T }) => options.web ?? options.default,
    },
    ScrollView: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
      <div data-testid={testID}>{children}</div>
    ),
    Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
      <div data-testid={testID}>{children}</div>
    ),
    useWindowDimensions: () => ({ width: 480, height: 800, scale: 1, fontScale: 1 }),
  };
});
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: (factory: unknown) => (typeof factory === "function" ? {} : factory) },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("lucide-react-native", () => {
  const Icon = () => <span />;
  return {
    ArrowRight: Icon,
    Camera: Icon,
    List: Icon,
    MessageSquare: Icon,
    Plus: Icon,
    Search: Icon,
    TriangleAlert: Icon,
  };
});
vi.mock("@/components/agent-status-dot", () => ({ AgentStatusDot: () => null }));
vi.mock("@/components/headers/back-header", () => ({
  BackHeader: ({
    title,
    onBack,
    rightContent,
  }: {
    title: string;
    onBack: () => void;
    rightContent?: ReactNode;
  }) => (
    <header>
      <button type="button" aria-label="back" onClick={onBack}>
        {title}
      </button>
      {rightContent}
    </header>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    disabled,
    onPress,
    testID,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    disabled?: boolean;
    onPress?: () => void;
    testID?: string;
    accessibilityLabel?: string;
  }) => (
    <button
      type="button"
      data-testid={testID}
      aria-label={accessibilityLabel}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/attachment-pill", () => ({
  AttachmentPill: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  AttachmentThumbnail: () => null,
}));
vi.mock("@/components/combined-model-selector", () => ({ CombinedModelSelector: () => null }));
vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: forwardRef<
    HTMLInputElement,
    {
      onChangeText?: (value: string) => void;
      onSubmitEditing?: () => void;
      accessibilityLabel?: string;
      placeholder?: string;
      testID?: string;
      initialValue?: string;
    }
  >((props, ref) => (
    <input
      ref={ref}
      aria-label={props.accessibilityLabel}
      placeholder={props.placeholder}
      data-testid={props.testID}
      defaultValue={props.initialValue}
    />
  )),
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading-spinner" />,
}));
vi.mock("@/composer/actions", () => ({ queueComposerMessage: vi.fn() }));
vi.mock("@/composer/attachments/submit", () => ({
  splitComposerAttachmentsForSubmit: () => ({ images: [], attachments: [] }),
}));
vi.mock("@/attachments/service", () => ({ encodeAttachmentsForSend: vi.fn(async () => []) }));
vi.mock("@/hooks/use-time-ago", () => ({ useTimeAgo: () => "now" }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { sendBehavior: "send" } }),
}));
vi.mock("@/hooks/use-agent-form-state", () => ({
  useAgentFormState: () => ({
    modelSelectorProviders: [],
    selectedProvider: null,
    selectedModel: "",
    selectedThinkingOptionId: "",
    isAllModelsLoading: false,
    isProviderModelsRefreshing: false,
    selectedServerId: "host-a",
    setProviderAndModelFromUser: vi.fn(),
    refetchProviderModelsIfStale: vi.fn(),
    refreshProviderModels: vi.fn(),
  }),
}));
vi.mock("@/navigation/host-route-context", () => ({ useHostRouteServerId: () => "host-a" }));
vi.mock("@/quick-input/use-quick-input-sessions", () => ({
  useQuickInputSessions: () => ({
    sessions: quickInput.sessions,
    isLoading: quickInput.isLoading,
    haveWorkspaces: false,
  }),
  useQuickInputRecentPrompts: () => ({}),
}));
vi.mock("@/quick-input/use-quick-input-slow-route", () => ({
  useQuickInputSlowRoute: () => ({
    status: "idle",
    orderedKeys: [],
    reason: null,
    confidence: "high",
    explanation: null,
    progress: null,
  }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => quickInput.hosts,
  getHostRuntimeStore: () => ({ getClient: () => null }),
}));
vi.mock("@/stores/navigation-active-workspace-store", () => ({
  useLastWorkspaceSelection: () => null,
  navigateToWorkspace: navigation.navigateToWorkspace,
}));
vi.mock("@/stores/session-store-hooks", () => ({ useWorkspaceDirectory: () => null }));
vi.mock("@/stores/session-store", () => ({
  selectAgentTurnPresentation: () => ({ isActive: false }),
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({ sessions: {}, setQueuedMessages: vi.fn() }),
}));
vi.mock("@/stores/draft-keys", () => ({
  buildDraftStoreKey: vi.fn(() => "draft:key"),
  generateDraftId: vi.fn(() => "draft-1"),
}));
vi.mock("@/stores/draft-store", () => ({
  useDraftStore: { getState: () => ({ getDraftInput: () => null, saveDraftInput: vi.fn() }) },
}));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: navigation.navigateToAgent }));
vi.mock("@/utils/host-routes", () => ({
  buildHostRootRoute: (serverId: string) => `/hosts/${serverId}`,
  buildOpenProjectRoute: () => "/open-project",
  buildSessionsRoute: () => "/sessions",
}));
vi.mock("@/screenshot/provider", () => ({ useScreenshotCapture: () => null }));
vi.mock("@/screenshot/pending-capture", () => ({ consumePendingScreenshot: () => null }));

import { QuickInputScreen } from "./quick-input-screen";

describe("QuickInputScreen lane S workflow", () => {
  beforeEach(() => {
    quickInput.sessions = [];
    quickInput.isLoading = false;
    quickInput.hosts = [{ serverId: "host-a", label: "Build host" }];
    navigation.push.mockReset();
    navigation.replace.mockReset();
    navigation.navigateToAgent.mockReset();
    navigation.navigateToWorkspace.mockReset();
  });

  afterEach(() => cleanup());

  it("shows the empty-session actions and routes to the session browser", () => {
    render(<QuickInputScreen />);

    expect(screen.getByText("quickInput.empty.title")).not.toBeNull();
    expect(screen.getByRole("button", { name: "quickInput.actions.newSession" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "quickInput.actions.browseAll" }));
    expect(navigation.push).toHaveBeenCalledWith("/sessions");
  });

  it("shows loading feedback instead of empty actions while sessions are loading", () => {
    quickInput.isLoading = true;

    render(<QuickInputScreen />);

    expect(screen.getByText("quickInput.loading")).not.toBeNull();
    expect(screen.queryByText("quickInput.empty.title")).toBeNull();
  });

  it("uses the host route when the user skips quick input", () => {
    render(<QuickInputScreen />);

    fireEvent.click(screen.getByRole("button", { name: "quickInput.actions.skip" }));
    expect(navigation.replace).toHaveBeenCalledWith("/hosts/host-a");
  });
});
