/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentScreenAgent } from "@/hooks/use-agent-screen-state-machine";
import type { TurnPresentation } from "@/timeline/turn-liveness";

const {
  empty: mockEmpty,
  renderModel: mockRenderModel,
  streamStrategy: mockStreamStrategy,
  mockViewportActions,
} = vi.hoisted(() => {
  const emptyComponent = () => null;
  const modelFixture = {
    history: [],
    segments: { historyVirtualized: [], historyMounted: [], liveHead: [] },
    turnTiming: { byAssistantId: new Map(), runningStartedAt: null },
    boundary: { hasVirtualizedHistory: false, hasMountedHistory: false, hasLiveHead: false },
  };
  const viewportActionsFixture = {
    scrollToBottom: vi.fn(),
    prepareForViewportChange: vi.fn(),
  };
  const strategyFixture = {
    render: (input: {
      listEmptyComponent: ReactNode;
      viewportRef: {
        current: {
          scrollToBottom: (reason?: string) => void;
          prepareForViewportChange: () => void;
        } | null;
      };
    }) => {
      input.viewportRef.current = viewportActionsFixture;
      return input.listEmptyComponent;
    },
    orderTail: (items: unknown[]) => items,
    orderHead: (items: unknown[]) => items,
    getNeighborIndex: () => null,
    getNeighborItem: () => undefined,
    collectAssistantResponseContent: () => "",
    isNearBottom: () => true,
    getBottomOffset: () => 0,
    getEdgeSlotProps: () => ({}),
    getMaintainVisibleContentPosition: () => undefined,
    getBottomAnchorTransportBehavior: () => ({
      verificationDelayFrames: 0,
      verificationRetryMode: "recheck",
    }),
    getHistoryLiveBoundaryIndex: () => null,
    getLiveHeadHistoryBoundaryIndex: () => null,
    getLatestItemIndex: () => null,
    getFrameChildOrder: () => "content-then-footer" as const,
    getFlatListInverted: () => false,
    getOverlayScrollbarInverted: () => false,
    shouldDisableParentScrollOnInlineDetailsExpansion: () => false,
    shouldAnchorBottomOnContentSizeChange: () => true,
    shouldAnimateManualScrollToBottom: () => false,
    shouldUseVirtualizedList: () => false,
  };
  return {
    empty: emptyComponent,
    renderModel: modelFixture,
    streamStrategy: strategyFixture,
    mockViewportActions: viewportActionsFixture,
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  I18nextProvider: ({ children }: { children?: ReactNode }) => children,
  initReactI18next: { type: "3rdParty", init() {} },
}));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Platform: {
      ...actual.Platform,
      OS: "web",
      select: (options: { default: string; web?: string }) => options.web ?? options.default,
    },
    NativeModules: {},
    StyleSheet: { ...actual.StyleSheet, create: () => ({}) },
    View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
      <div data-testid={testID}>{children}</div>
    ),
    Text: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
      <span data-testid={testID}>{children}</span>
    ),
    Pressable: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
      <button type="button" data-testid={testID}>
        {children}
      </button>
    ),
  };
});
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-reanimated")>();
  return {
    ...actual,
    default: {
      ...actual.default,
      View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    },
    FadeIn: { duration: () => ({}) },
    FadeOut: { duration: () => ({}) },
    Easing: { inOut: (value: unknown) => value, bezier: () => (value: unknown) => value, ease: {} },
  };
});
vi.mock("lucide-react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lucide-react-native")>();
  return {
    ...actual,
    Check: mockEmpty,
    CheckCircle: mockEmpty,
    ChevronDown: mockEmpty,
    X: mockEmpty,
  };
});
vi.mock("@/constants/layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/layout")>();
  return { ...actual, useIsCompactFormFactor: () => false };
});
vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("@/workspace/open-in-file-manager/outside-folder", () => ({
  useOpenOutsideWorkspaceFolder: () => vi.fn(),
}));
vi.mock("@tanstack/react-query", () => ({
  QueryClient: vi.fn(function QueryClient() {}),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/agent-stream/chat-find", () => ({
  ChatFind: ({ children }: { children?: ReactNode }) => children,
  ChatFindExpansion: ({ children }: { children: (full: boolean) => ReactNode }) => children(true),
}));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: mockEmpty }));
vi.mock("@/components/message", () => ({
  AssistantMessage: mockEmpty,
  SpeakMessage: mockEmpty,
  UserMessage: mockEmpty,
  Notification: mockEmpty,
  ToolCall: mockEmpty,
  TodoListCard: mockEmpty,
  CompactionMarker: mockEmpty,
  MessageOuterSpacingProvider: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/plan-card", () => ({ PlanCard: mockEmpty }));
vi.mock("@/stores/session-store", () => {
  const store = (selector: (state: { sessions: Record<string, never> }) => unknown) =>
    selector({ sessions: {} });
  store.getState = () => ({ sessions: {} });
  return { useSessionStore: store };
});
vi.mock("@/hooks/use-revealed-text", () => ({ useRevealedText: (text: string) => text }));
vi.mock("@/hooks/use-file-explorer-actions", () => ({
  useFileExplorerActions: () => ({ revealDirectory: vi.fn() }),
}));
vi.mock("@/hooks/use-load-older-agent-history", () => ({
  useLoadOlderAgentHistory: () => ({
    hasOlder: false,
    isLoadingOlder: false,
    progressKey: null,
    remoteProgressKey: null,
    onLoadOlder: vi.fn(() => false),
    onPrefetchOlder: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-settings", () => ({
  useSettings: (selector: (settings: Record<string, unknown>) => unknown) =>
    selector({
      autoExpandReasoning: false,
      toolCallDetailLevel: "full",
      chatOutlineEnabled: false,
      userMessageStyle: "plain",
    }),
  resolveContentMaxWidth: () => 720,
}));
vi.mock("@/appearance/color-scheme", () => ({ useThemeColorScheme: () => "dark" }));
vi.mock("./timeline-tail-navigation", () => ({ returnToTimelineTail: vi.fn() }));
vi.mock("@/components/tool-call-details", () => ({ ToolCallDetailsContent: mockEmpty }));
vi.mock("@/components/question-form-card", () => ({ QuestionFormCard: mockEmpty }));
vi.mock("@/components/tool-call-sheet", () => ({
  ToolCallSheetProvider: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("./presentation", () => ({
  createStreamPresentation: () => () => ({
    tail: [],
    head: [],
    turns: { liveTurn: null, hostIdByFoldedMessageId: new Map(), nestedItemIds: new Set() },
    groupsByHostId: new Map(),
    historyGroupUpdatesByHostId: new Map(),
    readingRowReplacements: new Map(),
  }),
  getStreamItemMessageId: (item: { id: string }) => item.id,
}));
vi.mock("./turn-activity", () => ({ TurnActivity: mockEmpty }));
vi.mock("./turn-activity-blocks", () => ({
  getShellCommandText: () => null,
  isShellToolCallItem: () => false,
}));
vi.mock("@/tool-calls/detail-level/overview/view", () => ({
  OverviewToolCallGroupView: mockEmpty,
}));
vi.mock("./model", () => ({ buildAgentStreamRenderModel: () => mockRenderModel }));
vi.mock("./strategy-resolver", () => ({ resolveStreamRenderStrategy: () => mockStreamStrategy }));
vi.mock("@/agent-stream/chat-outline/rail", () => ({ ChatOutlineRail: mockEmpty }));
vi.mock("@/agent-stream/chat-outline/model", () => ({
  resolveChatOutlineRailLayout: () => ({ visible: false, compact: false, leadingInset: 0 }),
}));
vi.mock("@/agent-stream/chat-outline/use-chat-outline", () => ({
  useChatOutline: () => ({ prompts: [], activePrompt: null, jumpToPrompt: vi.fn() }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    fetchAgentTimeline: vi.fn(),
    fetchAgentTimelineItemDetail: vi.fn(),
  }),
}));
vi.mock("@/timeline/timeline-sync-plan", () => ({ planTimelineTailFetch: () => ({}) }));
vi.mock("@/timeline/agent-timeline-item-detail", () => ({ loadToolCallDetail: vi.fn() }));
vi.mock("./turn-footer", () => ({
  CompletedTurnFooterRow: mockEmpty,
  TurnFooter: mockEmpty,
  TURN_FOOTER_BOTTOM_SPACING: 0,
}));
vi.mock("./bottom-overlay-inset", () => ({ resolveBottomOverlayTailInset: () => 0 }));
vi.mock("./layout", () => ({ layoutStream: () => ({ history: [], liveHead: [] }) }));
vi.mock("@/assistant-image/acquisition-cache", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/assistant-image/acquisition-cache")>();
  return { ...actual, createAssistantImageOccurrenceKey: () => "image" };
});
vi.mock("@/assistant-selection-copy/surface", () => ({
  AssistantSelectionCopySurface: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/notes/capture-context", () => ({
  NotesCaptureProvider: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/assistant-file-links", () => ({
  AssistantFileLinkResolverProvider: ({ children }: { children?: ReactNode }) => children,
  createInlinePathOpener: () => ({ open: vi.fn(), cancel: vi.fn() }),
}));
vi.mock("@/workspace/file-open", () => ({ createWorkspaceFileTabTarget: vi.fn() }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({ navigateToWorkspace: vi.fn() }));
vi.mock("@/hooks/use-stable-event", () => ({
  useStableEvent: (callback: (...args: never[]) => unknown) => callback,
}));
vi.mock("@/hooks/use-fork-agent", () => ({ useForkAgent: () => vi.fn() }));
vi.mock("@/utils/render-profiler", () => ({ recordRenderProfileReasons: vi.fn() }));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => true }));
vi.mock("./use-stream-history-window", () => ({
  useStreamHistoryWindow: () => ({
    start: 0,
    hasLocalHistory: false,
    revealLoadedHistory: vi.fn(),
    loadOlder: vi.fn(),
  }),
}));
vi.mock("@/plugins/timeline", () => ({
  PluginTimelineItemView: mockEmpty,
  useInstalledTimelineTransform: () => (item: unknown) => item,
}));

import { AgentStreamView } from "./view";

const context: AgentScreenAgent = {
  serverId: "server-1",
  id: "agent-1",
  status: "idle",
  cwd: "/repo",
  provider: "codex",
};
const turnPresentation: TurnPresentation = {
  isActive: false,
  isCancelling: false,
  startedAt: null,
  turnId: null,
};

describe("AgentStreamView lane J visible chain", () => {
  afterEach(() => cleanup());

  it("mounts the real view, renders empty history content, and restores the imperative viewport handle", () => {
    const ref = React.createRef<{ scrollToBottom(): void; prepareForViewportChange(): void }>();
    render(
      <AgentStreamView
        ref={ref}
        agentId="agent-1"
        serverId="server-1"
        context={context}
        streamItems={[]}
        pendingPermissions={new Map()}
        turnPresentation={turnPresentation}
      />,
    );

    expect(screen.getByText("agentStream.empty")).not.toBeNull();
    expect(ref.current).not.toBeNull();
    const handle = ref.current;
    if (!handle) throw new Error("AgentStreamView did not expose its viewport handle");
    handle.scrollToBottom();
    handle.prepareForViewportChange();
    expect(mockViewportActions.scrollToBottom).toHaveBeenCalledWith("jump-to-bottom");
    expect(mockViewportActions.prepareForViewportChange).toHaveBeenCalledTimes(1);
  });
});
