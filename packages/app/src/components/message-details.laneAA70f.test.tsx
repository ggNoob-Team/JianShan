/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserMessageImageAttachment, TodoEntry, TaskActivity } from "@/types/stream";
import type { AgentAttachment } from "@getpaseo/protocol/messages";

const clipboardCalls = vi.hoisted(() => [] as string[]);
const lightboxCalls = vi.hoisted(() => [] as Array<unknown>);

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
    accessibilityState?: { expanded?: boolean };
    disabled?: boolean;
    ellipsizeMode?: string;
    onPress?: () => void;
    onPressIn?: () => void;
    onPressOut?: () => void;
    onPointerEnter?: React.PointerEventHandler<HTMLElement>;
    onPointerLeave?: React.PointerEventHandler<HTMLElement>;
    onHoverIn?: React.PointerEventHandler<HTMLElement>;
    onHoverOut?: React.PointerEventHandler<HTMLElement>;
    messageText?: string;
    numberOfLines?: number;
    pointerEvents?: string;
  }
  interface PressableProps extends Omit<HostProps, "children"> {
    children?: React.ReactNode | ((state: PressableState) => React.ReactNode);
  }

  const hostProps = (props: HostProps) => {
    const {
      testID,
      accessibilityLabel,
      accessibilityRole,
      accessibilityState,
      style: _style,
      ellipsizeMode: _ellipsizeMode,
      onPressIn: _onPressIn,
      onPressOut: _onPressOut,
      messageText: _messageText,
      numberOfLines: _numberOfLines,
      pointerEvents,
      ...rest
    } = props;
    return {
      ...rest,
      "data-testid": testID,
      "aria-label": accessibilityLabel,
      role: accessibilityRole,
      "aria-expanded": accessibilityState?.expanded,
      "data-pointer-events": pointerEvents,
    };
  };

  const View = React.forwardRef<HTMLDivElement, HostProps>(function View(
    { children, ...props },
    ref,
  ) {
    return React.createElement("div", { ...hostProps(props), ref }, children);
  });
  const Text = ({ children, ...props }: HostProps) =>
    React.createElement("span", hostProps(props), children);
  const Pressable = React.forwardRef<HTMLButtonElement | HTMLDivElement, PressableProps>(
    function Pressable({ children, onPress, accessibilityRole, disabled, ...props }, ref) {
      const content =
        typeof children === "function"
          ? children({ hovered: false, pressed: false, focused: false })
          : children;
      return React.createElement(
        accessibilityRole === "button" ? "button" : "div",
        {
          ...hostProps({ ...props, accessibilityRole }),
          ref,
          onClick: disabled ? undefined : onPress,
          disabled: accessibilityRole === "button" ? disabled : undefined,
        },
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

vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ show: vi.fn(), copied: vi.fn(), error: vi.fn() }),
  ToastProvider: ({ children }: { children?: React.ReactNode }) => children,
  ToastApiProvider: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("@/watchdog", () => ({
  watchdog: null,
  startWatchdog: vi.fn(),
}));

vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-reanimated")>();
  interface AnimationBuilder {
    duration(milliseconds: number): AnimationBuilder;
  }
  const animationBuilder: AnimationBuilder = {
    duration: () => animationBuilder,
  };
  return {
    ...actual,
    FadeIn: animationBuilder,
    FadeOut: animationBuilder,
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
vi.mock("lucide-react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lucide-react-native")>();
  const icon = (name: string) => (props: Record<string, unknown>) =>
    React.createElement("span", { ...props, "data-testid": `icon-${name}` });
  return {
    ...actual,
    AlertTriangle: icon("AlertTriangle"),
    Check: icon("Check"),
    CheckCircle2: icon("CheckCircle2"),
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
  useRevealedText: (text: string) => text,
}));
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, values?: Record<string, unknown>) => {
        const labels: Record<string, string> = {
          "composer.attachments.openImage": "Open image",
          "message.actions.copyMessage": "Copy message",
          "message.actions.copyTurn": "Copy turn",
          "message.actions.copied": "Copied",
          "message.speak.header": "Spoke",
          "message.todo.empty": "No tasks yet.",
          "message.todo.activity.added": "Added",
          "message.todo.activity.started": "Started",
          "message.todo.activity.completed": "Completed",
        };
        if (key === "message.todo.activity.created") {
          return `Created ${String(values?.count)} tasks`;
        }
        return labels[key] ?? key;
      },
    }),
  };
});
vi.mock("@/attachments/attachment-pill-content", () => ({
  getAgentAttachmentPillContent: (attachment: AgentAttachment) => {
    if (attachment.type === "uploaded_file") {
      return { title: attachment.fileName, subtitle: attachment.mimeType, icon: null };
    }
    if (attachment.type === "text") {
      return { title: attachment.title ?? "Text", subtitle: "Text attachment", icon: null };
    }
    return { title: "Attachment", subtitle: attachment.type, icon: null };
  },
}));
vi.mock("@/components/attachment-pill", () => ({
  AttachmentFrame: ({
    children,
    onPress,
    accessibilityLabel,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
  }) =>
    React.createElement(
      onPress ? "button" : "div",
      { onClick: onPress, "aria-label": accessibilityLabel },
      children,
    ),
  AttachmentLabel: ({ title, subtitle }: { title: string; subtitle: string }) =>
    React.createElement("span", { "data-testid": "attachment-label" }, `${title} — ${subtitle}`),
  AttachmentThumbnail: ({ metadata }: { metadata: UserMessageImageAttachment }) =>
    React.createElement("span", { "data-testid": `thumbnail-${metadata.id}` }, metadata.fileName),
}));
vi.mock("@/components/message-attachments", () => ({
  CompactMessageAttachments: ({
    images,
    attachments,
  }: {
    images: UserMessageImageAttachment[];
    attachments: AgentAttachment[];
  }) =>
    React.createElement(
      "div",
      null,
      images.map((image) =>
        React.createElement(
          "button",
          {
            key: image.id,
            type: "button",
            "aria-label": "Open image",
            onClick: () => lightboxCalls.push({ type: "attachment", metadata: image }),
          },
          React.createElement("span", { "data-testid": `thumbnail-${image.id}` }, image.fileName),
        ),
      ),
      attachments.map((attachment) => {
        const label =
          attachment.type === "uploaded_file"
            ? `${attachment.fileName} — ${attachment.mimeType}`
            : attachment.type;
        return React.createElement(
          "span",
          {
            key: `${attachment.type}:${attachment.type === "uploaded_file" ? attachment.fileName : "attachment"}`,
            "data-testid": "attachment-label",
          },
          label,
        );
      }),
    ),
}));
vi.mock("@/components/attachment-lightbox", () => ({
  AttachmentLightbox: ({ source }: { source: unknown; onClose: () => void }) => {
    if (source) {
      lightboxCalls.push(source);
    }
    return source
      ? React.createElement("div", { "data-testid": "attachment-lightbox" }, "Lightbox open")
      : null;
  },
}));
vi.mock("@/components/assistant-fork-menu", () => ({
  AssistantForkMenu: () =>
    React.createElement("button", { type: "button", "aria-label": "Fork chat" }, "Fork"),
}));
vi.mock("@/components/rewind/rewind-menu", () => ({
  RewindMenu: () =>
    React.createElement("button", { type: "button", "aria-label": "Rewind message" }, "Rewind"),
}));
vi.mock("@/components/rewind/use-rewind-agent-mutation", () => ({
  useRewindAgentMutation: () => ({ isPending: false, rewindAgent: vi.fn() }),
}));
vi.mock("@/components/task-list-row", () => ({
  TaskListRow: ({ task }: { task: TodoEntry }) =>
    React.createElement(
      "div",
      { "data-testid": `task-${task.id ?? task.text}` },
      `${task.completed ? "done" : "open"}: ${task.text}`,
    ),
}));
vi.mock("@/components/user-message", () => ({
  MessagePreview: ({ children }: { children?: React.ReactNode }) => children,
  MessageSender: () => null,
}));
vi.mock("@/components/user-message-bubble", () => ({
  UserMessageBubble: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("div", { "data-testid": "user-bubble" }, children),
  UserMessageBubbleText: ({
    message,
    dataSet,
  }: {
    message: string;
    dataSet?: Record<string, string>;
  }) => React.createElement("span", { ...dataSet, "data-testid": "user-message-text" }, message),
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => React.createElement("span", { "data-testid": "loading-spinner" }),
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: React.ReactNode }) => children,
  TooltipContent: () => null,
  TooltipTrigger: ({ children }: { children?: React.ReactNode }) => children,
}));
vi.mock("@/notes/add-to-notes-button", () => ({
  AddToNotesButton: () =>
    React.createElement("button", { type: "button", "aria-label": "Add to notes" }, "Notes"),
}));
vi.mock("@/components/ui/combobox", () => ({
  Combobox: () => null,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onPress }: { children?: React.ReactNode; onPress?: () => void }) =>
    React.createElement("button", { type: "button", onClick: onPress }, children),
}));
vi.mock("@/components/markdown/renderer", () => ({ MarkdownRenderer: () => null }));
vi.mock("./message-compaction-label", () => ({ getCompactionMarkerLabel: () => "Compacted" }));
vi.mock("./tool-call-detail-controller", () => ({
  areToolCallPropsEqual: () => true,
  useToolCallController: () => ({ planCard: null, badgeProps: {}, presentation: { icon: null } }),
}));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => false }));
vi.mock("@/utils/assistant-message-height-estimate", () => ({
  setAssistantMessageHeight: vi.fn(),
}));
vi.mock("@/utils/clipboard", () => ({ copyToClipboard: vi.fn() }));
vi.mock("@/utils/render-profiler", () => ({ isRenderProfileEnabled: () => false }));
vi.mock("@/utils/rich-clipboard", () => ({
  writeMarkdownToRichClipboard: vi.fn(async (content: string) => {
    clipboardCalls.push(content);
  }),
}));
vi.mock("@/utils/rich-clipboard-default-environment", () => ({
  getDefaultMarkdownClipboardEnvironment: () => ({}),
}));
vi.mock("@/utils/time", () => ({
  formatDuration: (milliseconds: number) => `${milliseconds}ms`,
  formatMessageTimestamp: () => "12:34",
  formatMessageTimestamp24Hour: () => "18:45",
}));
vi.mock("@/styles/unistyles-inline-style", () => ({
  inlineUnistylesStyle: (style: unknown) => style,
}));

import {
  AssistantTurnFooter,
  LiveElapsed,
  Notification,
  SpeakMessage,
  TodoListCard,
  TurnCopyButton,
  UserMessage,
} from "./message";

const image: UserMessageImageAttachment = {
  id: "image-1",
  mimeType: "image/png",
  storageType: "web-indexeddb",
  storageKey: "image-1",
  fileName: "diagram.png",
  byteSize: 42,
  createdAt: 1,
};
const uploadedAttachment: AgentAttachment = {
  type: "uploaded_file",
  id: "file-1",
  fileName: "notes.txt",
  mimeType: "text/plain",
  size: 12,
  path: "/tmp/notes.txt",
};
const bubbleProps = { bubbleStyle: "tonal" as const, bubbleColorScheme: "dark" as const };
const messageActor = { clientId: "client-1", clientName: "Desktop" };
const copyAnswer = () => "**answer**";
const assistantOutput = () => "assistant output";
const forkChat = () => undefined;
const completedAt = new Date(1_000);
const todoItems: TodoEntry[] = [
  { id: "task-1", text: "Review the diff", completed: true, status: "completed" },
  { id: "task-2", text: "Run the checks", completed: false, status: "pending" },
];
const todoActivity: TaskActivity = { type: "created", count: 2 };

beforeEach(() => {
  clipboardCalls.length = 0;
  lightboxCalls.length = 0;
  vi.spyOn(Date, "now").mockReturnValue(5_000);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("message details AA70f visible behavior", () => {
  it("renders user text, image and file attachments, then opens the selected image lightbox", () => {
    render(
      <UserMessage
        itemId="message-1"
        message="Please inspect these files"
        images={[image]}
        attachments={[uploadedAttachment]}
        timestamp={1}
        actor={messageActor}
        {...bubbleProps}
      />,
    );

    expect(screen.getByTestId("user-message-text").textContent).toBe("Please inspect these files");
    expect(screen.getByTestId("thumbnail-image-1").textContent).toBe("diagram.png");
    expect(screen.getByTestId("attachment-label").textContent).toBe("notes.txt — text/plain");
    expect(screen.getByTestId("user-message-actor").textContent).toBe("Desktop");
    expect(screen.queryByTestId("attachment-lightbox")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Open image" }));

    expect(lightboxCalls.at(-1)).toEqual({ type: "attachment", metadata: image });
  });

  it("keeps pending user messages busy and reveals trailing actions only after hover", async () => {
    const view = render(
      <UserMessage
        itemId="message-2"
        message="Run the migration"
        timestamp={1}
        isPending
        {...bubbleProps}
      />,
    );

    expect(screen.getByTestId("user-message").getAttribute("aria-busy")).toBe("true");
    expect(
      screen.getByTestId("user-message-trailing-row").getAttribute("data-pointer-events"),
    ).toBe("none");
    expect(screen.getByRole("button", { name: "Copy message" })).not.toBeNull();

    view.rerender(
      <UserMessage itemId="message-2" message="Run the migration" timestamp={1} {...bubbleProps} />,
    );
    const content = screen.getByTestId("user-message").firstElementChild;
    expect(content).not.toBeNull();
    fireEvent.pointerEnter(content as HTMLElement);

    expect(screen.getByTestId("user-message").getAttribute("aria-busy")).toBe("false");
    expect(screen.getByRole("button", { name: "Copy message" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Add to notes" })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(clipboardCalls).toEqual(["Run the migration"]);
  });

  it("copies a turn and exposes the copied state in the button label", async () => {
    render(<TurnCopyButton getContent={copyAnswer} accessibilityLabel="Copy answer" />);

    const copyButton = screen.getByRole("button", { name: "Copy answer" });
    fireEvent.click(copyButton);
    await act(async () => {
      await Promise.resolve();
    });

    expect(clipboardCalls).toEqual(["**answer**"]);
    expect(screen.getByRole("button", { name: "Copied" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Copy answer" })).toBeNull();
  });

  it("renders completed footer controls and omits completion metadata while the turn is active", () => {
    const view = render(<AssistantTurnFooter getContent={assistantOutput} />);

    expect(screen.getByTestId("turn-completed-footer")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Copy turn" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Add to notes" })).not.toBeNull();
    expect(screen.queryByTestId("turn-completed-timestamp")).toBeNull();

    view.rerender(
      <AssistantTurnFooter
        getContent={assistantOutput}
        completedAt={completedAt}
        onFork={forkChat}
      />,
    );

    expect(screen.getByTestId("turn-completed-timestamp").textContent).toBe("18:45");
    expect(screen.getByRole("button", { name: "Fork chat" })).not.toBeNull();
  });

  it("renders a frozen elapsed value when inactive and computes the active value from the clock", () => {
    render(<LiveElapsed startedAt={new Date(4_000)} active={false} testID="elapsed" />);
    expect(screen.getByTestId("elapsed").textContent).toBe("1000ms");

    vi.spyOn(Date, "now").mockReturnValue(9_500);
    const view = render(<LiveElapsed startedAt={new Date(4_000)} active testID="active-elapsed" />);
    expect(screen.getByTestId("active-elapsed").textContent).toBe("5500ms");
    view.unmount();
  });

  it("renders spoken content with its visible header and message body", () => {
    render(<SpeakMessage message="I found two matching files." timestamp={1} />);

    expect(screen.getByTestId("speak-message").textContent).toBe(
      "SpokeI found two matching files.",
    );
    expect(screen.getByText("Spoke").previousElementSibling?.getAttribute("data-icon")).toBe(
      "MicVocal",
    );
  });

  it("maps notification severity to its icon while keeping the error message selectable", () => {
    const view = render(<Notification level="info" message="Connection restored" />);
    expect(screen.getByText("Connection restored").textContent).toBe("Connection restored");
    expect(
      screen
        .getByText("Connection restored")
        .parentElement?.parentElement?.querySelector("[data-icon='Info']"),
    ).not.toBeNull();

    view.rerender(<Notification level="error" message="Connection failed" disableOuterSpacing />);
    expect(screen.queryByText("Connection restored")).toBeNull();
    expect(screen.getByText("Connection failed").textContent).toBe("Connection failed");
  });

  it("expands a todo activity card and renders the current task states", () => {
    render(<TodoListCard items={todoItems} activity={todoActivity} />);

    expect(screen.getByText("Created 2 tasks")).not.toBeNull();
    expect(screen.queryByTestId("task-task-1")).toBeNull();

    fireEvent.click(screen.getByText("Created 2 tasks"));

    expect(screen.getByTestId("task-task-1").textContent).toBe("done: Review the diff");
    expect(screen.getByTestId("task-task-2").textContent).toBe("open: Run the checks");
  });
});
