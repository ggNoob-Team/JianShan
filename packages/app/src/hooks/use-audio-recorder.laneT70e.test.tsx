/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAudioRecorder, type AudioCaptureConfig } from "./use-audio-recorder.web";
import { useDictationAudioSource } from "./use-dictation-audio-source.web";
import type { DictationAudioSourceConfig } from "./use-dictation-audio-source.types";

class FixtureTrack {
  stop = vi.fn();
}

class FixtureStream {
  readonly track = new FixtureTrack();
  getTracks(): FixtureTrack[] {
    return [this.track];
  }
}

class FixtureBlobEvent extends Event {
  readonly data: Blob;
  readonly timecode = 0;

  constructor(data: Blob) {
    super("dataavailable");
    this.data = data;
  }
}

class FixtureMediaRecorder extends EventTarget {
  static instances: FixtureMediaRecorder[] = [];
  static supported = "audio/webm;codecs=opus";
  static isTypeSupported(type: string): boolean {
    return type === FixtureMediaRecorder.supported;
  }

  readonly stream: FixtureStream;
  readonly options: MediaRecorderOptions;
  readonly mimeType = FixtureMediaRecorder.supported;
  state: RecordingState = "inactive";
  startCalls: Array<number | undefined> = [];
  ondataavailable: ((event: BlobEvent) => void) | null = null;

  constructor(stream: FixtureStream, options: MediaRecorderOptions) {
    super();
    this.stream = stream;
    this.options = options;
    FixtureMediaRecorder.instances.push(this);
  }

  start(timeslice?: number): void {
    this.startCalls.push(timeslice);
    this.state = "recording";
  }

  stop(): void {
    this.state = "inactive";
  }

  emitData(blob: Blob): void {
    this.ondataavailable?.(new FixtureBlobEvent(blob));
  }

  emitStop(): void {
    this.dispatchEvent(new Event("stop"));
  }
}

class FixtureAnalyser {
  fftSize = 0;
  disconnect = vi.fn();
  getByteTimeDomainData(data: Uint8Array): void {
    data.fill(160);
  }
}

interface ProcessorFixture {
  connect: () => void;
  disconnect: ReturnType<typeof vi.fn>;
  onaudioprocess: ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null;
}

class FixtureAudioContext {
  static instances: FixtureAudioContext[] = [];
  readonly destination = {};
  readonly sampleRate = 48_000;
  readonly analyser = new FixtureAnalyser();
  readonly close = vi.fn(async () => undefined);
  readonly source = {
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  readonly processor: ProcessorFixture = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onaudioprocess: null,
  };
  readonly gain = {
    gain: { value: 0 },
    connect: vi.fn(),
    disconnect: vi.fn(),
  };

  constructor() {
    FixtureAudioContext.instances.push(this);
  }

  createMediaStreamSource(): typeof this.source {
    return this.source;
  }

  createAnalyser(): FixtureAnalyser {
    return this.analyser;
  }

  createScriptProcessor(): ProcessorFixture {
    return this.processor;
  }

  createGain(): typeof this.gain {
    return this.gain;
  }

  emitSamples(samples: Float32Array): void {
    this.processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => samples } });
  }
}

const streamQueue: FixtureStream[] = [];
const getUserMedia = vi.fn(async () => streamQueue.shift() ?? new FixtureStream());

function installMediaFixtures() {
  FixtureMediaRecorder.instances = [];
  FixtureAudioContext.instances = [];
  streamQueue.length = 0;
  getUserMedia.mockImplementation(async () => streamQueue.shift() ?? new FixtureStream());
  vi.stubGlobal("MediaRecorder", FixtureMediaRecorder);
  vi.stubGlobal("AudioContext", FixtureAudioContext);
  Object.defineProperty(window, "MediaRecorder", {
    configurable: true,
    value: FixtureMediaRecorder,
  });
  Object.defineProperty(window, "AudioContext", {
    configurable: true,
    value: FixtureAudioContext,
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
}

afterEach(() => {
  vi.unstubAllGlobals();
  getUserMedia.mockReset();
});

describe("web audio recorder lane T behavior", () => {
  beforeEach(installMediaFixtures);

  it("records continuous chunks with deterministic constraints and emits speech segments", async () => {
    const onAudioLevel = vi.fn();
    const onSpeechSegment = vi.fn();
    const config: AudioCaptureConfig = {
      sampleRate: 16_000,
      numberOfChannels: 1,
      bitRate: 64_000,
      enableContinuousRecording: true,
      onAudioLevel,
      onSpeechSegment,
    };
    const { result, unmount } = renderHook(() => useAudioRecorder(config));
    const stream = new FixtureStream();
    streamQueue.push(stream);

    await act(async () => {
      await result.current.start();
    });
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        channelCount: 1,
        sampleRate: 16_000,
        noiseSuppression: true,
        echoCancellation: true,
        autoGainControl: true,
      },
    });
    const recorder = FixtureMediaRecorder.instances[0];
    expect(recorder?.options).toEqual({
      mimeType: "audio/webm;codecs=opus",
      audioBitsPerSecond: 64_000,
    });
    expect(recorder?.startCalls).toEqual([1000]);
    expect(result.current.isRecording()).toBe(true);

    const segment = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
    recorder?.emitData(segment);
    expect(onSpeechSegment).toHaveBeenCalledWith(segment);

    await act(async () => {
      const stopping = result.current.stop();
      recorder?.emitStop();
      await stopping;
    });
    expect(stream.track.stop).toHaveBeenCalledOnce();
    expect(result.current.isRecording()).toBe(false);
    expect(onAudioLevel).toHaveBeenCalledWith(0.5);
    unmount();
  });

  it("reports microphone access failures and never leaves recording state active", async () => {
    getUserMedia.mockRejectedValueOnce(new Error("permission denied"));
    const { result, unmount } = renderHook(() => useAudioRecorder());

    await expect(
      act(async () => {
        await result.current.start();
      }),
    ).rejects.toThrow("Failed to access microphone: permission denied");
    expect(result.current.isRecording()).toBe(false);
    expect(FixtureMediaRecorder.instances).toHaveLength(0);
    unmount();
  });

  it("rejects duplicate starts and releases tracks when the hook unmounts", async () => {
    const stream = new FixtureStream();
    streamQueue.push(stream);
    const { result, unmount } = renderHook(() => useAudioRecorder());
    await act(async () => {
      await result.current.start();
    });
    await expect(result.current.start()).rejects.toThrow("Already recording");
    unmount();
    expect(stream.track.stop).toHaveBeenCalledOnce();
  });
});

describe("web dictation audio source lane T behavior", () => {
  beforeEach(installMediaFixtures);

  it("resamples PCM callbacks, publishes volume, and closes the graph on stop", async () => {
    const onPcmSegment = vi.fn();
    const config: DictationAudioSourceConfig = { onPcmSegment };
    const { result, unmount } = renderHook(() => useDictationAudioSource(config));
    const stream = new FixtureStream();
    streamQueue.push(stream);

    await act(async () => {
      await result.current.start();
    });
    const context = FixtureAudioContext.instances[0];
    if (!context) throw new Error("Expected audio context fixture");
    const samples = new Float32Array(48_000);
    samples.fill(0.25);
    act(() => context.emitSamples(samples));
    expect(result.current.volume).toBe(0.5);
    expect(onPcmSegment).toHaveBeenCalledOnce();
    const base64 = onPcmSegment.mock.calls[0]?.[0];
    if (typeof base64 !== "string") throw new Error("Expected PCM base64 segment");
    expect(Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))).toHaveLength(
      32_000,
    );

    await act(async () => {
      await result.current.stop();
    });
    expect(context.source.disconnect).toHaveBeenCalledOnce();
    expect(context.processor.disconnect).toHaveBeenCalledOnce();
    expect(context.gain.disconnect).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
    expect(stream.track.stop).toHaveBeenCalledOnce();
    expect(result.current.volume).toBe(0);
    unmount();
  });

  it("rejects unavailable audio contexts and reports microphone failures without leaking a stream", async () => {
    vi.stubGlobal("AudioContext", undefined);
    Object.defineProperty(window, "AudioContext", { configurable: true, value: undefined });
    const first = renderHook(() =>
      useDictationAudioSource({ onPcmSegment: vi.fn(), onError: vi.fn() }),
    );
    await expect(first.result.current.start()).rejects.toThrow(
      "Browser audio capture is unavailable.",
    );
    first.unmount();

    installMediaFixtures();
    getUserMedia.mockRejectedValueOnce(new Error("device offline"));
    const onError = vi.fn();
    const second = renderHook(() => useDictationAudioSource({ onPcmSegment: vi.fn(), onError }));
    await expect(second.result.current.start()).rejects.toThrow("device offline");
    expect(onError).not.toHaveBeenCalled();
    second.unmount();
  });
});
