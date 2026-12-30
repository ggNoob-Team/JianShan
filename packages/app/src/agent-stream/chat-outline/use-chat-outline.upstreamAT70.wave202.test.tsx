// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import type { StreamViewportHandle } from "../strategy";
import type { StreamItem } from "@/types/stream";
import { useChatOutline } from "./use-chat-outline";

interface Prompt {
  seq: number;
  timestamp: string;
  preview: string;
}

interface PromptIndex {
  epoch: string;
  prompts: Prompt[];
}

const runtime = vi.hoisted(() => ({
  listAgentTimelinePrompts: vi.fn(),
  fetchAgentTimeline: vi.fn(),
  subscribeAgentTimeline: vi.fn(() => {
    throw new Error("The outline must reuse the viewed timeline");
  }),
}));

vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => runtime,
    fetchAgentTimeline: runtime.fetchAgentTimeline,
  }),
}));

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function index(...seqs: number[]): PromptIndex {
  return {
    epoch: "epoch-1",
    prompts: seqs.map((seq) => ({
      seq,
      timestamp: new Date(seq).toISOString(),
      preview: `prompt-${seq}`,
    })),
  };
}

type ScrollToMessage = NonNullable<StreamViewportHandle["scrollToMessage"]>;

function viewport(
  scrollToMessage: ReturnType<typeof vi.fn<ScrollToMessage>>,
): RefObject<StreamViewportHandle | null> {
  return {
    current: {
      scrollToBottom: vi.fn(),
      prepareForViewportChange: vi.fn(),
      holdRow: vi.fn(),
      scrollToMessage,
    },
  };
}

function promptSequences(prompts: readonly Prompt[]): number[] {
  return prompts.map((prompt) => prompt.seq);
}

function promptItem(seq: number, id = `prompt-${seq}`): StreamItem {
  return {
    kind: "user_message",
    id,
    text: `prompt-${seq}`,
    timestamp: new Date(seq),
    timelineCursor: { epoch: "epoch-1", seq, anchorSeq: seq },
  };
}

describe("useChatOutline upstream Wave202 behavior", () => {
  beforeEach(() => {
    runtime.listAgentTimelinePrompts.mockReset();
    runtime.fetchAgentTimeline.mockReset();
    runtime.subscribeAgentTimeline.mockClear();
  });

  it("publishes the visible prompt for each reading position and releases the listener", async () => {
    runtime.listAgentTimelinePrompts.mockResolvedValue(index(10, 20));
    const scrollToMessage = vi.fn<ScrollToMessage>();
    const { result } = renderHook(() =>
      useChatOutline({
        agentId: "agent-1",
        serverId: "server-1",
        timelineEpoch: "epoch-1",
        tail: [],
        head: [],
        enabled: true,
        viewportRef: viewport(scrollToMessage),
        onJumpError: vi.fn(),
      }),
    );

    await waitFor(() => expect(result.current.prompts).toHaveLength(2));
    const source = result.current.activePrompt;
    const changes: Array<number | null> = [];
    const unsubscribe = source.subscribe(() => changes.push(source.getActiveSeq()));

    act(() => result.current.reportReadingPosition(9));
    act(() => result.current.reportReadingPosition(15));
    act(() => result.current.reportReadingPosition(25));
    act(() => result.current.reportReadingPosition(null));

    expect(source.getActiveSeq()).toBeNull();
    expect(changes).toEqual([10, 20, null]);

    unsubscribe();
    act(() => result.current.reportReadingPosition(15));
    expect(source.getActiveSeq()).toBe(10);
    expect(changes).toEqual([10, 20, null]);
  });

  it("refreshes when a new prompt enters the live head but ignores assistant-only head updates", async () => {
    runtime.listAgentTimelinePrompts
      .mockResolvedValueOnce(index(1))
      .mockResolvedValueOnce(index(1, 5));
    const scrollToMessage = vi.fn<ScrollToMessage>();
    const { result, rerender } = renderHook(
      ({ head }: { head: StreamItem[] }) =>
        useChatOutline({
          agentId: "agent-1",
          serverId: "server-1",
          timelineEpoch: "epoch-1",
          tail: [],
          head,
          enabled: true,
          viewportRef: viewport(scrollToMessage),
          onJumpError: vi.fn(),
        }),
      { initialProps: { head: [] as StreamItem[] } },
    );

    await waitFor(() => expect(result.current.prompts).toHaveLength(1));
    rerender({
      head: [
        {
          kind: "assistant_message",
          id: "assistant-live",
          text: "streaming",
          timestamp: new Date(2),
        },
      ],
    });
    expect(runtime.listAgentTimelinePrompts).toHaveBeenCalledTimes(1);

    rerender({ head: [promptItem(5)] });
    await waitFor(() => expect(runtime.listAgentTimelinePrompts).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(promptSequences(result.current.prompts)).toEqual([1, 5]));
  });

  it("jumps directly to a loaded history prompt when no reveal is required", async () => {
    runtime.listAgentTimelinePrompts.mockResolvedValue(index(7));
    const scrollToMessage = vi.fn<ScrollToMessage>();
    const revealLoadedMessage = vi.fn(() => false);
    const { result } = renderHook(() =>
      useChatOutline({
        agentId: "agent-1",
        serverId: "server-1",
        timelineEpoch: "epoch-1",
        tail: [promptItem(7, "history-prompt")],
        head: [],
        enabled: true,
        viewportRef: viewport(scrollToMessage),
        onJumpError: vi.fn(),
        mountedHistoryMessageIds: new Set(["history-prompt"]),
        revealLoadedMessage,
      }),
    );

    await waitFor(() => expect(result.current.prompts).toHaveLength(1));
    await act(async () => result.current.jumpToPrompt(7));
    expect(revealLoadedMessage).toHaveBeenCalledWith("history-prompt");
    expect(runtime.fetchAgentTimeline).not.toHaveBeenCalled();
    expect(scrollToMessage).toHaveBeenCalledWith("history-prompt");
    expect(scrollToMessage).toHaveBeenCalledTimes(1);
  });

  it("cancels an old prompt-index response when disabled and accepts only the next enabled response", async () => {
    const stale = deferred<PromptIndex>();
    const current = deferred<PromptIndex>();
    runtime.listAgentTimelinePrompts
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(current.promise);
    const scrollToMessage = vi.fn<ScrollToMessage>();
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useChatOutline({
          agentId: "agent-1",
          serverId: "server-1",
          timelineEpoch: "epoch-1",
          tail: [],
          head: [],
          enabled,
          viewportRef: viewport(scrollToMessage),
          onJumpError: vi.fn(),
        }),
      { initialProps: { enabled: true } },
    );

    await waitFor(() => expect(runtime.listAgentTimelinePrompts).toHaveBeenCalledTimes(1));
    rerender({ enabled: false });
    await act(async () => stale.resolve(index(99)));
    expect(result.current.prompts).toEqual([]);

    rerender({ enabled: true });
    await waitFor(() => expect(runtime.listAgentTimelinePrompts).toHaveBeenCalledTimes(2));
    expect(result.current.prompts).toEqual([]);
    await act(async () => current.resolve(index(2)));
    await waitFor(() => expect(promptSequences(result.current.prompts)).toEqual([2]));
  });

  it("resets a pending unloaded jump when the timeline epoch changes before fetch settles", async () => {
    runtime.listAgentTimelinePrompts.mockResolvedValue(index(4));
    const fetch = deferred<void>();
    runtime.fetchAgentTimeline.mockReturnValue(fetch.promise);
    const scrollToMessage = vi.fn<ScrollToMessage>();
    const onJumpError = vi.fn();
    const { result, rerender } = renderHook(
      ({ timelineEpoch }: { timelineEpoch: string | null }) =>
        useChatOutline({
          agentId: "agent-1",
          serverId: "server-1",
          timelineEpoch,
          tail: [],
          head: [],
          enabled: true,
          viewportRef: viewport(scrollToMessage),
          onJumpError,
        }),
      { initialProps: { timelineEpoch: "epoch-1" } },
    );

    await waitFor(() => expect(result.current.prompts).toHaveLength(1));
    act(() => result.current.jumpToPrompt(4));
    await waitFor(() => expect(runtime.fetchAgentTimeline).toHaveBeenCalledOnce());
    expect(runtime.fetchAgentTimeline).toHaveBeenCalledWith(
      "server-1",
      "agent-1",
      expect.objectContaining({
        direction: "before",
        projection: "projected",
        wholeTurns: true,
        mergeWindow: true,
        cursor: expect.objectContaining({ epoch: "epoch-1" }),
      }),
    );

    rerender({ timelineEpoch: "epoch-2" });
    await act(async () => fetch.resolve());
    expect(scrollToMessage).not.toHaveBeenCalled();
    expect(onJumpError).not.toHaveBeenCalled();
  });
});
