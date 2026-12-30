/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { DictationAudioSourceConfig } from "./use-dictation-audio-source.types";
import { useDictation } from "./use-dictation";
import { useDictationAudioSource } from "./use-dictation-audio-source.native";

interface NativeAudioCallbacks {
  onCaptureData: (pcm: Uint8Array) => void;
  onVolumeLevel: (level: number) => void;
  onError: (error: Error) => void;
  onInterruption: () => void;
  onCaptureAvailabilityChange: (available: boolean) => void;
}

const nativeAudioHarness = vi.hoisted(() => {
  const engine = {
    initialize: vi.fn(async () => undefined),
    startCapture: vi.fn(async () => undefined),
    stopCapture: vi.fn(async () => undefined),
    destroy: vi.fn(async () => undefined),
  };
  let callbacks: NativeAudioCallbacks | null = null;
  const createAudioEngine = vi.fn(
    (next: NativeAudioCallbacks, _options: { captureMode: "dictation" }) => {
      callbacks = next;
      return engine;
    },
  );
  return {
    engine,
    createAudioEngine,
    requireCallbacks(): NativeAudioCallbacks {
      if (callbacks === null) {
        throw new Error("Expected native audio callbacks");
      }
      return callbacks;
    },
    reset() {
      callbacks = null;
      createAudioEngine.mockReset();
      createAudioEngine.mockImplementation(
        (next: NativeAudioCallbacks, _options: { captureMode: "dictation" }) => {
          callbacks = next;
          return engine;
        },
      );
      engine.initialize.mockReset();
      engine.initialize.mockResolvedValue(undefined);
      engine.startCapture.mockReset();
      engine.startCapture.mockResolvedValue(undefined);
      engine.stopCapture.mockReset();
      engine.stopCapture.mockResolvedValue(undefined);
      engine.destroy.mockReset();
      engine.destroy.mockResolvedValue(undefined);
    },
  };
});

vi.mock("@/audio", () => ({
  createAudioEngine: nativeAudioHarness.createAudioEngine,
}));

const audioSourceHarness = vi.hoisted(() => {
  let latestConfig: DictationAudioSourceConfig | null = null;
  const source = {
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    volume: 0.25,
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
      source.volume = 0.25;
      source.isPaused = false;
    },
  };
});

vi.mock("@/hooks/use-dictation-audio-source", () => ({
  useDictationAudioSource(config: DictationAudioSourceConfig) {
    audioSourceHarness.setConfig(config);
    return audioSourceHarness.source;
  },
}));

interface DictationClientFixture {
  client: DaemonClient;
  starts: ReturnType<typeof vi.fn>;
  chunks: ReturnType<typeof vi.fn>;
  finishes: ReturnType<typeof vi.fn>;
  cancels: ReturnType<typeof vi.fn>;
}

function createClientFixture(label: string): DictationClientFixture {
  const client = new DaemonClient({
    url: `ws://offline.native-${label}.test`,
    clientId: `lane-ac70i-${label}`,
  });
  Object.defineProperty(client, "isConnected", { configurable: true, get: () => true });

  const rawListeners = new Set<(message: SessionOutboundMessage) => void>();
  const starts = vi.fn(async (_dictationId: string, _format: string): Promise<void> => undefined);
  const chunks = vi.fn((dictationId: string, seq: number, _data: string, _format: string) => {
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
  client.subscribeRawMessages = (listener) => {
    rawListeners.add(listener);
    return () => {
      rawListeners.delete(listener);
    };
  };

  return { client, starts, chunks, finishes, cancels };
}

afterEach(() => {
  nativeAudioHarness.reset();
  audioSourceHarness.reset();
});

describe("native dictation lane AC70i", () => {
  it("captures native PCM, exposes pause and interruption callbacks, and releases the engine", async () => {
    const onPcmSegment = vi.fn();
    const onError = vi.fn();
    const onInterruption = vi.fn();
    const { result, unmount } = renderHook(() =>
      useDictationAudioSource({ onPcmSegment, onError, onInterruption }),
    );

    await act(async () => {
      await result.current.start();
    });
    await act(async () => {
      await result.current.start();
    });

    expect(nativeAudioHarness.createAudioEngine).toHaveBeenCalledTimes(1);
    expect(nativeAudioHarness.engine.initialize).not.toHaveBeenCalled();
    expect(nativeAudioHarness.engine.startCapture).toHaveBeenCalledTimes(2);

    const callbacks = nativeAudioHarness.requireCallbacks();
    act(() => {
      callbacks.onCaptureData(new Uint8Array([1, 2, 3]));
      callbacks.onVolumeLevel(0.82);
      callbacks.onCaptureAvailabilityChange(false);
      callbacks.onInterruption();
    });
    expect(onPcmSegment).toHaveBeenCalledWith("AQID");
    expect(result.current.volume).toBe(0.82);
    expect(result.current.isPaused).toBe(true);
    expect(onInterruption).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.stop();
    });
    expect(nativeAudioHarness.engine.stopCapture).toHaveBeenCalledOnce();
    expect(result.current.volume).toBe(0);

    unmount();
    expect(nativeAudioHarness.engine.destroy).toHaveBeenCalledOnce();
  });

  it("records native PCM through the daemon boundary and confirms a transcript", async () => {
    const fixture = createClientFixture("confirm");
    const onTranscript = vi.fn();
    const { result, unmount } = renderHook(() =>
      useDictation({ client: fixture.client, onTranscript }),
    );

    await act(async () => {
      await result.current.startDictation();
    });
    const config = audioSourceHarness.requireConfig();
    act(() => config.onPcmSegment("bmF0aXZlLXBjbQ=="));

    expect(result.current).toMatchObject({
      isRecording: true,
      isProcessing: false,
      status: { kind: "recording" },
      error: null,
    });
    expect(fixture.starts).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.confirmDictation();
    });
    expect(fixture.chunks).toHaveBeenCalledWith(
      expect.any(String),
      0,
      "bmF0aXZlLXBjbQ==",
      "audio/pcm;rate=16000;bits=16",
    );
    expect(fixture.finishes).toHaveBeenCalledWith(expect.any(String), 0);
    expect(onTranscript).toHaveBeenCalledWith("confirm transcript", {
      requestId: expect.any(String),
    });
    expect(result.current).toMatchObject({
      isRecording: false,
      isProcessing: false,
      partialTranscript: "",
      status: { kind: "idle" },
      error: null,
    });

    unmount();
    expect(audioSourceHarness.source.stop).toHaveBeenCalledTimes(2);
  });

  it("enters failed state after native interruption, then retries buffered PCM", async () => {
    const fixture = createClientFixture("retry");
    const onTranscript = vi.fn();
    const onPermanentFailure = vi.fn();
    fixture.finishes.mockResolvedValue({ dictationId: "retry-id", text: "retry transcript" });
    const { result, unmount } = renderHook(() =>
      useDictation({ client: fixture.client, onTranscript, onPermanentFailure }),
    );

    await act(async () => {
      await result.current.startDictation();
    });
    const config = audioSourceHarness.requireConfig();
    act(() => config.onPcmSegment("aW50ZXJydXB0ZWQtbmF0aXZlLXBjbQ=="));
    act(() => config.onInterruption?.());

    expect(fixture.cancels).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({
      isRecording: false,
      isProcessing: false,
      status: { kind: "failed" },
      error: "Dictation was interrupted by another audio source.",
    });
    expect(onPermanentFailure).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Dictation was interrupted by another audio source." }),
      { requestId: expect.any(String) },
    );
    expect(onTranscript).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.retryFailedDictation();
    });
    expect(fixture.starts).toHaveBeenCalledTimes(2);
    expect(fixture.finishes).toHaveBeenCalledTimes(1);
    expect(onTranscript).toHaveBeenCalledWith("retry transcript", {
      requestId: expect.any(String),
    });
    expect(result.current).toMatchObject({
      isRecording: false,
      isProcessing: false,
      status: { kind: "idle" },
      error: null,
      partialTranscript: "",
    });

    unmount();
  });

  it("cancels a pending native confirmation on unmount and suppresses the late result", async () => {
    const fixture = createClientFixture("cleanup");
    const deferred: {
      resolve?: (result: { dictationId: string; text: string }) => void;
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
    const config = audioSourceHarness.requireConfig();
    act(() => config.onPcmSegment("Y2xlYW51cC1uYXRpdmUtcGNt"));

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
    expect(audioSourceHarness.source.stop).toHaveBeenCalledTimes(2);

    const resolveFinish = deferred.resolve;
    const pendingConfirmation = confirmation;
    if (resolveFinish === undefined || pendingConfirmation === null) {
      throw new Error("Expected native confirmation to reach the daemon boundary");
    }
    const finishContainer: { resolve: (result: { dictationId: string; text: string }) => void } = {
      resolve: resolveFinish,
    };
    await act(async () => {
      finishContainer.resolve({ dictationId: "late-native-finish", text: "late transcript" });
      await pendingConfirmation;
    });
    expect(onTranscript).not.toHaveBeenCalled();
  });
});
