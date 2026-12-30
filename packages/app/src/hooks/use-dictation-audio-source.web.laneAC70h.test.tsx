/** @vitest-environment jsdom */
import { Blob as NodeBlob } from "node:buffer";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDictationAudioSource } from "./use-dictation-audio-source.web";
import type { DictationAudioSourceConfig } from "./use-dictation-audio-source.types";

class FixtureTrack {
  readonly stop = vi.fn();
}

class FixtureStream {
  readonly track = new FixtureTrack();

  getTracks(): FixtureTrack[] {
    return [this.track];
  }
}

interface ProcessorFixture {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  onaudioprocess: ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null;
}

class FixtureAudioContext {
  static instances: FixtureAudioContext[] = [];
  static failSource = false;

  readonly destination = {};
  readonly sampleRate = 48_000;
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
  readonly decodeAudioData = vi.fn(async () => {
    const samples = new Float32Array(8_000);
    samples.fill(0.25);
    return { getChannelData: () => samples, sampleRate: 8_000 };
  });

  constructor() {
    FixtureAudioContext.instances.push(this);
  }

  createMediaStreamSource(): typeof this.source {
    if (FixtureAudioContext.failSource) {
      throw new Error("source unavailable");
    }
    return this.source;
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
  readonly stream: FixtureStream;
  readonly options: MediaRecorderOptions;
  readonly mimeType = "audio/webm;codecs=opus";
  state: RecordingState = "inactive";
  ondataavailable: ((event: BlobEvent) => void) | null = null;

  constructor(stream: FixtureStream, options: MediaRecorderOptions) {
    super();
    this.stream = stream;
    this.options = options;
    FixtureMediaRecorder.instances.push(this);
  }

  start(): void {
    this.state = "recording";
  }

  stop(): void {
    this.state = "inactive";
    this.dispatchEvent(new Event("stop"));
  }

  emitData(blob: Blob): void {
    this.ondataavailable?.(new FixtureBlobEvent(blob));
  }
}

const streamQueue: FixtureStream[] = [];
const getUserMedia = vi.fn(async () => streamQueue.shift() ?? new FixtureStream());

function installBrowserFixtures(): void {
  FixtureAudioContext.instances = [];
  FixtureAudioContext.failSource = false;
  FixtureMediaRecorder.instances = [];
  streamQueue.length = 0;
  getUserMedia.mockImplementation(async () => streamQueue.shift() ?? new FixtureStream());

  vi.stubGlobal("AudioContext", FixtureAudioContext);
  vi.stubGlobal("MediaRecorder", FixtureMediaRecorder);
  vi.stubGlobal("Blob", NodeBlob);
  Object.defineProperty(window, "AudioContext", {
    configurable: true,
    value: FixtureAudioContext,
  });
  Object.defineProperty(window, "MediaRecorder", {
    configurable: true,
    value: FixtureMediaRecorder,
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
}

function pcmByteLength(base64: string): number {
  return atob(base64).length;
}

function createPcm16Wav(sampleRate: number, samples: Int16Array): Blob {
  const buffer = new ArrayBuffer(44 + samples.byteLength);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + samples.byteLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, samples.byteLength, true);
  new Int16Array(buffer, 44, samples.length).set(samples);
  return new Blob([buffer], { type: "audio/wav" });
}

function sourceConfig(
  onPcmSegment: (pcm16Base64: string) => void,
  onError?: (error: Error) => void,
): DictationAudioSourceConfig {
  return { onPcmSegment, onError };
}

afterEach(() => {
  vi.unstubAllGlobals();
  getUserMedia.mockReset();
});

describe("web dictation audio source lane AC70h", () => {
  beforeEach(installBrowserFixtures);

  it("captures, resamples, and cancels a partial PCM segment without retaining the graph", async () => {
    const onPcmSegment = vi.fn();
    const stream = new FixtureStream();
    streamQueue.push(stream);
    const { result, unmount } = renderHook(() =>
      useDictationAudioSource(sourceConfig(onPcmSegment)),
    );

    await act(async () => {
      await result.current.start();
    });
    const context = FixtureAudioContext.instances[0];
    if (!context) throw new Error("Expected a browser audio context");

    const samples = new Float32Array(4_800);
    samples.fill(0.4);
    act(() => context.emitSamples(samples));
    expect(result.current.volume).toBeCloseTo(0.8, 6);
    expect(onPcmSegment).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.stop();
    });
    expect(onPcmSegment).toHaveBeenCalledOnce();
    const segment = onPcmSegment.mock.calls[0]?.[0];
    expect(typeof segment).toBe("string");
    if (typeof segment !== "string") throw new Error("Expected a base64 PCM segment");
    expect(pcmByteLength(segment)).toBe(3_200);
    expect(context.processor.onaudioprocess).toBeNull();
    expect(context.source.disconnect).toHaveBeenCalledOnce();
    expect(context.processor.disconnect).toHaveBeenCalledOnce();
    expect(context.gain.disconnect).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
    expect(stream.track.stop).toHaveBeenCalledOnce();
    expect(result.current.volume).toBe(0);

    act(() => context.emitSamples(samples));
    expect(onPcmSegment).toHaveBeenCalledOnce();
    unmount();
  });

  it("switches the active PCM callback while preserving one live capture source", async () => {
    const firstCallback = vi.fn();
    const secondCallback = vi.fn();
    const stream = new FixtureStream();
    streamQueue.push(stream);
    const { result, rerender, unmount } = renderHook(
      ({ onPcmSegment }: DictationAudioSourceConfig) => useDictationAudioSource({ onPcmSegment }),
      { initialProps: sourceConfig(firstCallback) },
    );

    await act(async () => {
      await result.current.start();
    });
    const context = FixtureAudioContext.instances[0];
    if (!context) throw new Error("Expected a browser audio context");
    const samples = new Float32Array(48_000);
    samples.fill(0.1);
    act(() => context.emitSamples(samples));
    expect(firstCallback).toHaveBeenCalledOnce();

    rerender(sourceConfig(secondCallback));
    act(() => context.emitSamples(samples));
    expect(firstCallback).toHaveBeenCalledOnce();
    expect(secondCallback).toHaveBeenCalledOnce();
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(FixtureAudioContext.instances).toHaveLength(1);

    await act(async () => {
      await result.current.stop();
    });
    expect(stream.track.stop).toHaveBeenCalledOnce();
    unmount();
  });

  it("falls back to MediaRecorder, flushes a WAV, and recovers after a later capture failure", async () => {
    const onPcmSegment = vi.fn();
    const onError = vi.fn();
    const stream = new FixtureStream();
    streamQueue.push(stream);
    const { result, unmount } = renderHook(() =>
      useDictationAudioSource(sourceConfig(onPcmSegment, onError)),
    );

    getUserMedia.mockRejectedValueOnce(new Error("device offline"));
    await expect(
      act(async () => {
        await result.current.start();
      }),
    ).rejects.toThrow("device offline");
    expect(onError).not.toHaveBeenCalled();
    expect(FixtureMediaRecorder.instances).toHaveLength(0);

    FixtureAudioContext.failSource = true;
    await act(async () => {
      await result.current.start();
    });
    const recorder = FixtureMediaRecorder.instances[0];
    if (!recorder) throw new Error("Expected MediaRecorder fallback");
    expect(recorder.stream).toBe(stream);
    expect(recorder.options).toEqual({ mimeType: "audio/webm;codecs=opus" });
    const wavSamples = new Int16Array(8_000);
    wavSamples.fill(2_000);
    recorder.emitData(createPcm16Wav(8_000, wavSamples));

    const stopping = result.current.stop();
    await act(async () => {
      await stopping;
    });
    expect(onPcmSegment).toHaveBeenCalledOnce();
    const segment = onPcmSegment.mock.calls[0]?.[0];
    expect(typeof segment).toBe("string");
    if (typeof segment !== "string") throw new Error("Expected decoded WAV PCM");
    expect(pcmByteLength(segment)).toBe(32_000);
    expect(stream.track.stop).toHaveBeenCalledOnce();
    expect(FixtureAudioContext.instances[0]?.close).toHaveBeenCalledOnce();
    unmount();
  });

  it("cleans up an active recorder on unmount and ignores a stale recorder error", async () => {
    FixtureAudioContext.failSource = true;
    const onPcmSegment = vi.fn();
    const onError = vi.fn();
    const stream = new FixtureStream();
    streamQueue.push(stream);
    const { result, unmount } = renderHook(() =>
      useDictationAudioSource(sourceConfig(onPcmSegment, onError)),
    );

    await act(async () => {
      await result.current.start();
    });
    const recorder = FixtureMediaRecorder.instances[0];
    if (!recorder) throw new Error("Expected MediaRecorder fallback");
    await act(async () => {
      unmount();
      await Promise.resolve();
    });

    expect(recorder.state).toBe("inactive");
    expect(stream.track.stop).toHaveBeenCalledOnce();
    expect(FixtureAudioContext.instances[0]?.close).toHaveBeenCalledOnce();
    recorder.dispatchEvent(new Event("error"));
    expect(onError).not.toHaveBeenCalled();
    expect(onPcmSegment).not.toHaveBeenCalled();
  });
});
