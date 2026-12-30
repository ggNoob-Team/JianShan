/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const markdownRenderCalls = vi.hoisted(() => [] as Array<{ text: string; streaming: boolean }>);

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  interface PressableState {
    hovered: boolean;
    pressed: boolean;
    focused: boolean;
  }

  interface HostProps {
    children?: React.ReactNode;
    testID?: string;
    style?: unknown;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    disabled?: boolean;
    onClick?: React.MouseEventHandler<HTMLElement>;
    onPress?: () => void;
    onPointerEnter?: React.PointerEventHandler<HTMLElement>;
    onPointerLeave?: React.PointerEventHandler<HTMLElement>;
  }

  interface PressableProps extends Omit<HostProps, "children"> {
    children?: React.ReactNode | ((state: PressableState) => React.ReactNode);
  }

  const dataProps = (props: HostProps) => {
    const { style } = props;
    const styles = Array.isArray(style) ? style.flat(Infinity) : [style];
    const userSelect = styles.find(
      (value): value is { userSelect: string } =>
        typeof value === "object" && value !== null && "userSelect" in value,
    )?.userSelect;
    return {
      "data-testid": props.testID,
      "data-user-select": userSelect,
      "aria-label": props.accessibilityLabel,
      role: props.accessibilityRole,
    };
  };

  const View = React.forwardRef<HTMLDivElement, HostProps>(function View(
    { children, onPointerEnter, onPointerLeave, ...props },
    ref,
  ) {
    return React.createElement(
      "div",
      { ...dataProps(props), ref, onPointerEnter, onPointerLeave },
      children,
    );
  });

  const Text = ({ children, ...props }: HostProps) =>
    React.createElement("span", dataProps(props), children);

  const Pressable = React.forwardRef<HTMLButtonElement | HTMLDivElement, PressableProps>(
    function Pressable({ children, onPress, accessibilityRole, disabled, ...props }, ref) {
      const content =
        typeof children === "function"
          ? children({ hovered: false, pressed: false, focused: false })
          : children;
      const hostProps = {
        ...dataProps({ ...props, accessibilityRole }),
        ref,
        onClick: disabled ? undefined : onPress,
      };
      return React.createElement(
        accessibilityRole === "button" ? "button" : "div",
        { ...hostProps, ...(accessibilityRole === "button" ? { disabled } : {}) },
        content,
      );
    },
  );

  return {
    ...actual,
    Platform: {
      OS: "web",
      select: (options: { ios?: string; android?: string; default?: string }) =>
        options.default ?? options.ios ?? options.android ?? "normal",
    },
    Pressable,
    Text,
    View,
  };
});

vi.mock("react-native-unistyles", () => {
  const theme = {
    spacing: { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24 },
    colors: {
      foreground: "#fff",
      foregroundMuted: "#aaa",
      mutedForeground: "#888",
      popoverForeground: "#fff",
      destructive: "#f00",
      border: "#333",
      borderAccent: "#444",
      surface0: "#000",
      surface1: "#111",
      surface2: "#222",
      palette: {
        blue: { 300: "#6cf" },
        amber: { 500: "#fc0" },
        red: { 300: "#fca5a5" },
        green: { 500: "#22c55e" },
      },
    },
    fontFamily: { ui: "system", mono: "monospace" },
    fontSize: { sm: 12, base: 14, content: 16 },
    fontWeight: { normal: "400" },
    borderRadius: { sm: 4, md: 6, lg: 8, xl: 10, "2xl": 12, full: 999 },
    borderWidth: { 1: 1 },
    iconSize: { sm: 14, md: 18, lg: 22 },
    opacity: { 50: 0.5 },
    shadow: { md: {} },
  };
  return {
    StyleSheet: {
      create: (factory: unknown) =>
        typeof factory === "function"
          ? (factory as (value: typeof theme) => unknown)(theme)
          : factory,
    },
    withUnistyles: (component: unknown) => component,
  };
});

vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-reanimated")>();
  return {
    ...actual,
    Keyframe: class Keyframe {
      duration(_milliseconds: number): this {
        return this;
      }
    },
    cancelAnimation: vi.fn(),
    useAnimatedStyle: () => ({}),
    useSharedValue: (value: number) => ({ value }),
    withRepeat: (value: unknown) => value,
    withTiming: (value: unknown) => value,
  };
});

vi.mock("react-native-svg", () => ({
  default: "svg",
  Defs: "defs",
  Rect: "rect",
  Stop: "stop",
  LinearGradient: "linearGradient",
}));
vi.mock("@react-native-masked-view/masked-view", () => ({ default: "div" }));
vi.mock("lucide-react-native", () => {
  const icon = (name: string) => (props: Record<string, unknown>) =>
    React.createElement("span", { ...props, "data-testid": `icon-${name}` });
  return {
    Check: icon("Check"),
    CheckSquare: icon("CheckSquare"),
    ChevronRight: icon("ChevronRight"),
    CircleDot: icon("CircleDot"),
    Copy: icon("Copy"),
    FileSymlink: icon("FileSymlink"),
    Info: icon("Info"),
    MicVocal: icon("MicVocal"),
    Plus: icon("Plus"),
    Scissors: icon("Scissors"),
    TriangleAlertIcon: icon("TriangleAlertIcon"),
    XCircle: icon("XCircle"),
  };
});

vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/constants/layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/layout")>();
  return { ...actual, useIsCompactFormFactor: () => false };
});
vi.mock("@/hooks/use-fine-pointer", () => ({ useHasFinePointer: () => true }));
vi.mock("@/hooks/use-stable-event", () => ({ useStableEvent: (fn: unknown) => fn }));
vi.mock("@/hooks/use-revealed-text", () => ({
  useRevealedText: (text: string, phase: string) =>
    phase === "streaming" ? text.slice(0, 4) : text,
}));
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});
vi.mock("@/plugins/react-native/composer-controls", () => ({
  Toggle: () => null,
  Select: () => null,
  Action: () => null,
  Combobox: () => null,
}));
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text, streaming }: { text: string; streaming?: boolean }) => {
    markdownRenderCalls.push({ text, streaming: Boolean(streaming) });
    return React.createElement(
      "div",
      { "data-testid": "markdown-renderer", "data-streaming": String(Boolean(streaming)) },
      text,
    );
  },
}));
vi.mock("./message-compaction-label", () => ({
  getCompactionMarkerLabel: ({ status }: { status: string }) =>
    status === "loading" ? "Compacting..." : "Context compacted",
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => React.createElement("span", { "data-testid": "loading-spinner" }),
}));
vi.mock("@/components/assistant-fork-menu", () => ({ AssistantForkMenu: () => null }));
vi.mock("@/components/attachment-lightbox", () => ({ AttachmentLightbox: () => null }));
vi.mock("@/components/attachment-pill", () => ({
  AttachmentFrame: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  AttachmentLabel: () => null,
  AttachmentThumbnail: () => null,
}));
vi.mock("@/components/rewind/rewind-menu", () => ({ RewindMenu: () => null }));
vi.mock("@/components/rewind/use-rewind-agent-mutation", () => ({
  useRewindAgentMutation: () => ({ isPending: false, rewindAgent: vi.fn() }),
}));
vi.mock("@/components/task-list-row", () => ({ TaskListRow: () => null }));
vi.mock("@/components/user-message-bubble", () => ({
  UserMessageBubble: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", null, children),
  UserMessageBubbleText: ({ message }: { message: string }) =>
    React.createElement("span", null, message),
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: React.ReactNode }) => children,
  TooltipContent: () => null,
  TooltipTrigger: ({ children }: { children?: React.ReactNode }) => children,
}));
vi.mock("@/notes/add-to-notes-button", () => ({ AddToNotesButton: () => null }));
vi.mock("@/attachments/attachment-pill-content", () => ({
  getAgentAttachmentPillContent: () => ({ title: "attachment", subtitle: "file", icon: null }),
}));
vi.mock("./tool-call-detail-controller", () => ({
  areToolCallPropsEqual: () => true,
  useToolCallController: () => ({ planCard: null, badgeProps: {}, presentation: { icon: null } }),
}));
vi.mock("@/utils/assistant-message-height-estimate", () => ({
  setAssistantMessageHeight: vi.fn(),
}));
vi.mock("@/utils/clipboard", () => ({ copyToClipboard: vi.fn() }));
vi.mock("@/utils/render-profiler", () => ({ isRenderProfileEnabled: () => false }));
vi.mock("@/utils/rich-clipboard", () => ({ writeMarkdownToRichClipboard: vi.fn() }));
vi.mock("@/utils/rich-clipboard-default-environment", () => ({
  getDefaultMarkdownClipboardEnvironment: () => ({}),
}));
vi.mock("@/utils/time", () => ({
  formatDuration: () => "0s",
  formatMessageTimestamp: () => "12:00",
  formatMessageTimestamp24Hour: () => "12:00",
}));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => false }));

import { AssistantMessage, CompactionMarker } from "./message";

describe("message AA70 visible behavior", () => {
  beforeEach(() => {
    markdownRenderCalls.length = 0;
    vi.stubGlobal("React", React);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders distinct loading and completed compaction markers", () => {
    const view = render(React.createElement(CompactionMarker, { status: "loading" }));

    expect(screen.getByTestId("loading-spinner")).not.toBeNull();
    expect(screen.getByText("Compacting...")).not.toBeNull();

    view.rerender(React.createElement(CompactionMarker, { status: "completed" }));

    expect(screen.queryByTestId("loading-spinner")).toBeNull();
    expect(document.querySelector("[data-icon='Scissors']")).not.toBeNull();
    expect(screen.getByText("Context compacted")).not.toBeNull();
  });

  it("keeps assistant text selectable and marks revealed streaming content", () => {
    const view = render(
      React.createElement(AssistantMessage, {
        occurrenceKey: "turn-1",
        message: "complete assistant response",
        timestamp: 0,
        phase: "complete",
      }),
    );

    expect(screen.getByTestId("assistant-message").getAttribute("data-user-select")).toBe("text");
    expect(screen.getByTestId("markdown-renderer").textContent).toBe("complete assistant response");
    expect(screen.getByTestId("markdown-renderer").getAttribute("data-streaming")).toBe("false");
    expect(markdownRenderCalls).toEqual([
      { text: "complete assistant response", streaming: false },
    ]);

    view.rerender(
      React.createElement(AssistantMessage, {
        occurrenceKey: "turn-1",
        message: "streaming assistant response",
        timestamp: 0,
        phase: "streaming",
      }),
    );

    expect(screen.getByTestId("markdown-renderer").textContent).toBe("stre");
    expect(screen.getByTestId("markdown-renderer").getAttribute("data-streaming")).toBe("true");
    expect(markdownRenderCalls.at(-1)).toEqual({ text: "stre", streaming: true });
  });
});
