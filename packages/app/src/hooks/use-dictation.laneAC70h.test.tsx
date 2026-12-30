/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ConnectionState } from "@getpaseo/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { DictationAudioSourceConfig } from "./use-dictation-audio-source.types";
import { useDictation } from "./use-dictation";

const audioHarness = vi.hoisted(() => {
  let latestConfig: DictationAudioSourceConfig | null = null;
  const source = {
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    volume: 0.35,
    isPaused: false,
  };
  return {
    source,
    setConfig(config: DictationAudioSourceConfig) {
      latestConfig = config;
    },
    requireConfig(): DictationAudioSourceConfig {
      if (latestConfig === null) {
        throw new Error("Expected dictation audio source config");
      }
      return latestConfig;
    },
    reset() {
      latestConfig = null;
      source.start.mockReset();
      source.start.mockResolvedValue(undefined);
      source.stop.mockReset();
      source.stop.mockResolvedValue(undefined);
      source.volume = 0.35;
      source.isPaused = false;
    },
  };
});

vi.mock("@/hooks/use-dictation-audio-source", () => ({
  useDictationAudioSource(config: DictationAudioSourceConfig) {
    audioHarness.setConfig(config);
    return audioHarness.source;
  },
}));

interface DictationClientFixture {
  client: DaemonClient;
  starts: ReturnType<typeof vi.fn>;
  chunks: ReturnType<typeof vi.fn>;
  finishes: ReturnType<typeof vi.fn>;
  cancels: ReturnType<typeof vi.fn>;
  emitConnection: (state: ConnectionState) => void;
  rawUnsubscribeCount: () => number;
}

function createClientFixture(label: string): DictationClientFixture {
  const client = new DaemonClient({
    url: `ws://offline.${label}.test`,
    clientId: `lane-ac70h-${label}`,
  });
  Object.defineProperty(client, "isConnected", { configurable: true, get: () => true });

  const connectionListeners = new Set<(state: ConnectionState) => void>();
  const rawListeners = new Set<(message: SessionOutboundMessage) => void>();
  let rawUnsubscribeCalls = 0;

  const starts = vi.fn(async (_dictationId: string, _format: string) => undefined);
  const chunks = vi.fn((dictationId: string, seq: number) => {
    for (const listener of rawListeners) {
      listener({
        type: "dictation_stream_ack",
        payload: { dictationId, ackSeq: seq },
      });
    }
  });
  const finishes = vi.fn(async (dictationId: string, _finalSeq: number) => ({
    dictationId,
    text: `${label} transcript`,
  }));
  const cancels = vi.fn();

  client.startDictationStream = starts;
  client.sendDictationStreamChunk = chunks;
  client.finishDictationStream = finishes;
  client.cancelDictationStream = cancels;
  client.subscribeConnectionStatus = (listener) => {
    connectionListeners.add(listener);
    listener({ status: "connected" });
    return () => {
      connectionListeners.delete(listener);
    };
  };
  client.subscribeRawMessages = (listener) => {
    rawListeners.add(listener);
    return () => {
      rawUnsubscribeCalls += 1;
      rawListeners.delete(listener);
    };
  };

  return {
    client,
    starts,
    chunks,
    finishes,
    cancels,
    emitConnection(state) {
      for (const listener of connectionListeners) {
        listener(state);
      }
    },
    rawUnsubscribeCount() {
      return rawUnsubscribeCalls;
    },
  };
}

afterEach(() => {
  audioHarness.reset();
});

describe("useDictation lane AC70h", () => {
  it("cancels one capture before a switched capture is confirmed", async () => {
    const fixture = createClientFixture("switch");
    const onTranscript = vi.fn();
    const { result, unmount } = renderHook(() =>
      useDictation({ client: fixture.client, onTranscript }),
    );

    await act(async () => {
      await result.current.startDictation();
    });
    const firstConfig = audioHarness.requireConfig();
    act(() => firstConfig.onPcmSegment("Zmlyc3Qtc2VnbWVudA=="));

    await act(async () => {
      await result.current.cancelDictation();
    });
    expect(fixture.cancels).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({
      isRecording: false,
      isProcessing: false,
      partialTranscript: "",
      status: { kind: "idle" },
      error: null,
    });

    await act(async () => {
      await result.current.startDictation();
    });
    const secondConfig = audioHarness.requireConfig();
    act(() => secondConfig.onPcmSegment("c2Vjb25kLXNlZ21lbnQ="));
    await act(async () => {
      await result.current.confirmDictation();
    });

    expect(fixture.starts).toHaveBeenCalledTimes(2);
    expect(fixture.chunks).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      0,
      "c2Vjb25kLXNlZ21lbnQ=",
      "audio/pcm;rate=16000;bits=16",
    );
    expect(fixture.finishes).toHaveBeenCalledWith(expect.any(String), 0);
    expect(onTranscript).toHaveBeenCalledTimes(1);
    expect(onTranscript).toHaveBeenCalledWith("switch transcript", {
      requestId: expect.any(String),
    });
    expect(result.current).toMatchObject({
      isRecording: false,
      isProcessing: false,
      status: { kind: "idle" },
      error: null,
    });

    unmount();
  });

  it("turns an audio interruption into a retryable failure and replays buffered PCM", async () => {
    const fixture = createClientFixture("interrupt");
    const onTranscript = vi.fn();
    const onPermanentFailure = vi.fn();
    const { result, unmount } = renderHook(() =>
      useDictation({ client: fixture.client, onTranscript, onPermanentFailure }),
    );

    await act(async () => {
      await result.current.startDictation();
    });
    const config = audioHarness.requireConfig();
    act(() => config.onPcmSegment("aW50ZXJydXB0LXNlZ21lbnQ="));
    act(() => config.onInterruption?.());

    expect(result.current).toMatchObject({
      isRecording: false,
      isProcessing: false,
      status: { kind: "failed" },
      error: "Dictation was interrupted by another audio source.",
    });
    expect(onPermanentFailure).toHaveBeenCalledTimes(1);
    expect(onPermanentFailure).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Dictation was interrupted by another audio source." }),
      { requestId: expect.any(String) },
    );
    expect(onTranscript).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.retryFailedDictation();
    });
    expect(fixture.starts).toHaveBeenCalledTimes(2);
    expect(fixture.finishes).toHaveBeenCalledWith(expect.any(String), 0);
    expect(onTranscript).toHaveBeenCalledWith("interrupt transcript", {
      requestId: expect.any(String),
    });
    expect(result.current).toMatchObject({
      status: { kind: "idle" },
      error: null,
      isProcessing: false,
      partialTranscript: "",
    });

    unmount();
  });

  it("switches clients while recording and ignores the old connection after the switch", async () => {
    const first = createClientFixture("old");
    const second = createClientFixture("new");
    const onTranscript = vi.fn();
    const { result, rerender, unmount } = renderHook(
      ({ client }: { client: DaemonClient }) => useDictation({ client, onTranscript }),
      { initialProps: { client: first.client } },
    );

    await act(async () => {
      await result.current.startDictation();
    });
    const config = audioHarness.requireConfig();
    act(() => config.onPcmSegment("c2NvcGUtc2VnbWVudA=="));

    rerender({ client: second.client });
    await act(async () => {
      await Promise.resolve();
    });
    expect(first.rawUnsubscribeCount()).toBe(1);
    expect(second.starts).toHaveBeenCalledTimes(1);
    expect(second.chunks).toHaveBeenCalledWith(
      expect.any(String),
      0,
      "c2NvcGUtc2VnbWVudA==",
      "audio/pcm;rate=16000;bits=16",
    );

    first.emitConnection({ status: "connected" });
    expect(second.starts).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.confirmDictation();
    });
    expect(second.finishes).toHaveBeenCalledWith(expect.any(String), 0);
    expect(onTranscript).toHaveBeenCalledWith("new transcript", {
      requestId: expect.any(String),
    });

    unmount();
    expect(second.rawUnsubscribeCount()).toBe(1);
  });

  it("cancels a pending confirmation on unmount and suppresses its late transcript", async () => {
    const fixture = createClientFixture("cleanup");
    const deferred: {
      resolve?: (value: { dictationId: string; text: string }) => void;
    } = {};
    fixture.finishes.mockImplementation(
      () =>
        new Promise<{ dictationId: string; text: string }>((resolve) => {
          deferred.resolve = resolve;
        }),
    );
    const onTranscript = vi.fn();
    const { result, unmount } = renderHook(() =>
      useDictation({ client: fixture.client, onTranscript }),
    );

    await act(async () => {
      await result.current.startDictation();
    });
    const config = audioHarness.requireConfig();
    act(() => config.onPcmSegment("Y2xlYW51cC1zZWdtZW50"));

    let confirmation: Promise<void> | null = null;
    act(() => {
      confirmation = result.current.confirmDictation();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toMatchObject({
      isRecording: false,
      isProcessing: true,
      status: { kind: "uploading" },
    });
    expect(fixture.finishes).toHaveBeenCalledWith(expect.any(String), 0);

    unmount();
    expect(audioHarness.source.stop).toHaveBeenCalledTimes(2);
    expect(fixture.rawUnsubscribeCount()).toBe(1);

    const finish = deferred.resolve;
    const pendingConfirmation = confirmation;
    if (finish === undefined || pendingConfirmation === null) {
      throw new Error("Expected confirmation to reach the offline finish adapter");
    }
    const finishContainer: { call: typeof finish } = { call: finish };
    await act(async () => {
      finishContainer.call({ dictationId: "late-finish", text: "late transcript" });
      await pendingConfirmation;
    });
    expect(onTranscript).not.toHaveBeenCalled();
  });
});
