/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { DictationAudioSourceConfig } from "./use-dictation-audio-source.types";
import { useDictation } from "./use-dictation";

const audioHarness = vi.hoisted(() => {
  let latestConfig: DictationAudioSourceConfig | null = null;
  const source = {
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    volume: 0.4,
    isPaused: false,
  };
  return {
    source,
    setConfig(config: DictationAudioSourceConfig) {
      latestConfig = config;
    },
    getConfig() {
      return latestConfig;
    },
    reset() {
      latestConfig = null;
      source.start.mockReset();
      source.start.mockResolvedValue(undefined);
      source.stop.mockReset();
      source.stop.mockResolvedValue(undefined);
      source.volume = 0.4;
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
}

function createClientFixture(): DictationClientFixture {
  const client = new DaemonClient({ url: "ws://offline.dictation.test", clientId: "lane-t70e" });
  Object.defineProperty(client, "isConnected", { configurable: true, get: () => true });

  let rawHandler: ((message: SessionOutboundMessage) => void) | null = null;
  const starts = vi.fn(async (_dictationId: string, _format: string) => undefined);
  const chunks = vi.fn((dictationId: string, seq: number) => {
    rawHandler?.({
      type: "dictation_stream_ack",
      payload: { dictationId, ackSeq: seq },
    });
  });
  const finishes = vi.fn(async (dictationId: string) => ({ dictationId, text: "recognized text" }));
  const cancels = vi.fn();

  client.startDictationStream = starts;
  client.sendDictationStreamChunk = chunks;
  client.finishDictationStream = finishes;
  client.cancelDictationStream = cancels;
  client.subscribeRawMessages = (handler) => {
    rawHandler = handler;
    return () => {
      rawHandler = null;
    };
  };

  return { client, starts, chunks, finishes, cancels };
}

afterEach(() => {
  audioHarness.reset();
  vi.useRealTimers();
});

describe("useDictation lane T behavior", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("starts recording, streams PCM, confirms a transcript, and releases on unmount", async () => {
    const fixture = createClientFixture();
    const onTranscript = vi.fn();
    const onError = vi.fn();
    const { result, unmount } = renderHook(() =>
      useDictation({
        client: fixture.client,
        onTranscript,
        onError,
        enableDuration: true,
      }),
    );

    await act(async () => {
      await result.current.startDictation();
    });
    expect(audioHarness.source.start).toHaveBeenCalledOnce();
    expect(result.current).toMatchObject({
      isRecording: true,
      isProcessing: false,
      status: { kind: "recording" },
    });
    expect(fixture.starts).toHaveBeenCalledWith(expect.any(String), "audio/pcm;rate=16000;bits=16");

    const config = audioHarness.getConfig();
    if (!config) throw new Error("Expected dictation audio source config");
    act(() => config.onPcmSegment("cGNtLXNlZ21lbnQ="));
    expect(fixture.chunks).toHaveBeenCalledWith(
      expect.any(String),
      0,
      "cGNtLXNlZ21lbnQ=",
      "audio/pcm;rate=16000;bits=16",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(result.current.duration).toBe(1);

    await act(async () => {
      await result.current.confirmDictation();
    });
    expect(audioHarness.source.stop).toHaveBeenCalledOnce();
    expect(fixture.finishes).toHaveBeenCalledWith(expect.any(String), 0);
    expect(onTranscript).toHaveBeenCalledWith("recognized text", { requestId: expect.any(String) });
    expect(result.current).toMatchObject({
      isRecording: false,
      isProcessing: false,
      status: { kind: "idle" },
      error: null,
    });

    unmount();
    expect(audioHarness.source.stop).toHaveBeenCalledTimes(2);
    expect(onError).not.toHaveBeenCalled();
  });

  it("cancels an active stream and clears buffered segments without submitting", async () => {
    const fixture = createClientFixture();
    const { result, unmount } = renderHook(() =>
      useDictation({ client: fixture.client, onTranscript: vi.fn() }),
    );
    await act(async () => {
      await result.current.startDictation();
    });
    const config = audioHarness.getConfig();
    if (!config) throw new Error("Expected dictation audio source config");
    act(() => config.onPcmSegment("c2VnbWVudA=="));

    await act(async () => {
      await result.current.cancelDictation();
    });
    expect(fixture.cancels).toHaveBeenCalledWith(expect.any(String));
    expect(audioHarness.source.stop).toHaveBeenCalledOnce();
    expect(fixture.finishes).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({
      isRecording: false,
      isProcessing: false,
      partialTranscript: "",
      status: { kind: "idle" },
      error: null,
    });
    unmount();
    expect(audioHarness.source.stop).toHaveBeenCalledTimes(2);
  });

  it("retains segments after a submission failure and retries successfully", async () => {
    const fixture = createClientFixture();
    const permanentFailure = vi.fn();
    const onTranscript = vi.fn();
    fixture.finishes
      .mockRejectedValueOnce(new Error("daemon rejected dictation"))
      .mockResolvedValueOnce({ dictationId: "retry-id", text: "retry transcript" });
    const { result, unmount } = renderHook(() =>
      useDictation({
        client: fixture.client,
        onTranscript,
        onPermanentFailure: permanentFailure,
      }),
    );
    await act(async () => {
      await result.current.startDictation();
    });
    const config = audioHarness.getConfig();
    if (!config) throw new Error("Expected dictation audio source config");
    act(() => config.onPcmSegment("c2VnbWVudA=="));

    await act(async () => {
      await result.current.confirmDictation();
    });
    expect(result.current.status).toEqual({ kind: "failed" });
    expect(result.current.error).toBe("daemon rejected dictation");
    expect(permanentFailure).toHaveBeenCalledWith(
      expect.objectContaining({ message: "daemon rejected dictation" }),
      { requestId: expect.any(String) },
    );
    expect(onTranscript).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.retryFailedDictation();
    });
    expect(fixture.starts).toHaveBeenCalledTimes(2);
    expect(fixture.finishes).toHaveBeenCalledTimes(2);
    expect(onTranscript).toHaveBeenCalledWith("retry transcript", {
      requestId: expect.any(String),
    });
    expect(result.current).toMatchObject({
      status: { kind: "idle" },
      error: null,
      isProcessing: false,
    });
    unmount();
  });

  it("returns to idle when microphone startup fails", async () => {
    const fixture = createClientFixture();
    const onError = vi.fn();
    audioHarness.source.start.mockRejectedValueOnce(new Error("permission denied"));
    const { result, unmount } = renderHook(() =>
      useDictation({ client: fixture.client, onTranscript: vi.fn(), onError }),
    );

    await act(async () => {
      await result.current.startDictation();
    });
    expect(audioHarness.source.stop).toHaveBeenCalledOnce();
    expect(fixture.starts).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({
      isRecording: false,
      isProcessing: false,
      status: { kind: "idle" },
      error: null,
    });
    expect(onError).not.toHaveBeenCalled();
    unmount();
  });

  it("honors start and confirm guards without touching the audio source", async () => {
    const fixture = createClientFixture();
    const canStart = vi.fn(() => false);
    const canConfirm = vi.fn(() => false);
    const { result, unmount } = renderHook(() =>
      useDictation({
        client: fixture.client,
        onTranscript: vi.fn(),
        canStart,
        canConfirm,
      }),
    );
    await act(async () => {
      await result.current.startDictation();
    });
    expect(canStart).toHaveBeenCalledOnce();
    expect(audioHarness.source.start).not.toHaveBeenCalled();

    canStart.mockReturnValue(true);
    await act(async () => {
      await result.current.startDictation();
    });
    await act(async () => {
      await result.current.confirmDictation();
    });
    expect(canConfirm).toHaveBeenCalledOnce();
    expect(result.current).toMatchObject({ status: { kind: "recording" }, isProcessing: false });
    await act(async () => {
      await result.current.cancelDictation();
    });
    unmount();
  });
});
