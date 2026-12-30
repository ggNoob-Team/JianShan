/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAudioEngine } from "./audio-engine.web";
import type { AudioEngineCallbacks, AudioPlaybackSource } from "./audio-engine-types";

interface AudioProcessEventFixture {
  inputBuffer: {
    getChannelData(channel: number): Float32Array;
  };
}

class FixtureTrack {
  readonly stop = vi.fn();
}

class FixtureStream {
  readonly track = new FixtureTrack();

  getTracks(): FixtureTrack[] {
    return [this.track];
  }
}

class FixtureAudioBuffer {
  readonly duration: number;
  private readonly samples: Float32Array;

  constructor(duration: number, samples = new Float32Array()) {
    this.duration = duration;
    this.samples = samples;
  }

  getChannelData(channel: number): Float32Array {
    expect(channel).toBe(0);
    return this.samples;
  }
}

class FixtureBufferSource extends EventTarget {
  buffer: FixtureAudioBuffer | null = null;
  readonly connect = vi.fn();
  readonly disconnect = vi.fn();
  readonly start = vi.fn();
  readonly stop = vi.fn();

  emitEnded(): void {
    this.dispatchEvent(new Event("ended"));
  }
}

class FixtureMediaSource {
  readonly connect = vi.fn();
  readonly disconnect = vi.fn();
}

class FixtureProcessor {
  onaudioprocess: ((event: AudioProcessEventFixture) => void) | null = null;
  readonly connect = vi.fn();
  readonly disconnect = vi.fn();

  emit(samples: Float32Array): void {
    this.onaudioprocess?.({
      inputBuffer: {
        getChannelData: (channel) => {
          expect(channel).toBe(0);
          return samples;
        },
      },
    });
  }
}

class FixtureGain {
  readonly gain = { value: 0 };
  readonly connect = vi.fn();
  readonly disconnect = vi.fn();
}

class FixtureAudioContext {
  static instances: FixtureAudioContext[] = [];
  static decodeFailure: Error | null = null;
  static captureSourceFailure: Error | null = null;

  state: AudioContextState = "suspended";
  readonly sampleRate = 48_000;
  readonly destination = {};
  readonly sources: FixtureBufferSource[] = [];
  readonly mediaSource = new FixtureMediaSource();
  readonly processor = new FixtureProcessor();
  readonly gain = new FixtureGain();
  readonly resume = vi.fn(async () => {
    this.state = "running";
  });
  readonly close = vi.fn(async () => {
    this.state = "closed";
  });
  readonly decodeAudioData = vi.fn(async (_buffer: ArrayBuffer) => {
    if (FixtureAudioContext.decodeFailure) {
      throw FixtureAudioContext.decodeFailure;
    }
    return new FixtureAudioBuffer(0.25);
  });

  constructor() {
    FixtureAudioContext.instances.push(this);
  }

  createBuffer(numberOfChannels: number, length: number, sampleRate: number): FixtureAudioBuffer {
    expect(numberOfChannels).toBe(1);
    expect(sampleRate).toBeGreaterThan(0);
    return new FixtureAudioBuffer(length / sampleRate, new Float32Array(length));
  }

  createBufferSource(): FixtureBufferSource {
    const bufferSource = new FixtureBufferSource();
    this.sources.push(bufferSource);
    return bufferSource;
  }

  createMediaStreamSource(stream: FixtureStream): FixtureMediaSource {
    expect(stream).toBeInstanceOf(FixtureStream);
    if (FixtureAudioContext.captureSourceFailure) {
      throw FixtureAudioContext.captureSourceFailure;
    }
    return this.mediaSource;
  }

  createScriptProcessor(
    bufferSize: number,
    inputChannels: number,
    outputChannels: number,
  ): FixtureProcessor {
    expect([bufferSize, inputChannels, outputChannels]).toEqual([4096, 1, 1]);
    return this.processor;
  }

  createGain(): FixtureGain {
    return this.gain;
  }
}

const getUserMedia = vi.fn<(constraints: MediaStreamConstraints) => Promise<FixtureStream>>();

function installBrowserFixtures(): void {
  FixtureAudioContext.instances = [];
  FixtureAudioContext.decodeFailure = null;
  FixtureAudioContext.captureSourceFailure = null;
  getUserMedia.mockResolvedValue(new FixtureStream());
  vi.stubGlobal("AudioContext", FixtureAudioContext);
  Object.defineProperty(window, "AudioContext", {
    configurable: true,
    value: FixtureAudioContext,
  });
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: true,
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
}

function callbacks(overrides: Partial<AudioEngineCallbacks> = {}): AudioEngineCallbacks {
  return {
    onCaptureData: vi.fn(),
    onVolumeLevel: vi.fn(),
    ...overrides,
  };
}

function source(bytes: number[], type: string): AudioPlaybackSource {
  return {
    size: bytes.length,
    type,
    arrayBuffer: async () => {
      const buffer = new ArrayBuffer(bytes.length);
      new Uint8Array(buffer).set(bytes);
      return buffer;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  getUserMedia.mockReset();
});

describe("web audio engine boundary behavior", () => {
  beforeEach(installBrowserFixtures);

  it("resumes suspended playback, decodes queued files in order, and switches only after ended", async () => {
    const engine = createAudioEngine(callbacks());
    const first = engine.play(source([1, 2, 3], "audio/wav"));
    const second = engine.play(source([0, 0, 0, 64], "audio/pcm;rate=8000;bits=16"));
    const context = FixtureAudioContext.instances[0];

    await vi.waitFor(() => expect(context.sources).toHaveLength(1));
    expect(context.resume).toHaveBeenCalledOnce();
    expect(context.sources[0]?.start).toHaveBeenCalledOnce();
    expect(context.sources[0]?.buffer?.duration).toBe(0.25);
    expect(engine.isPlaying()).toBe(true);

    context.sources[0]?.emitEnded();
    await vi.waitFor(() => expect(context.sources).toHaveLength(2));
    expect(context.sources[1]?.start).toHaveBeenCalledOnce();
    expect(context.sources[1]?.buffer?.duration).toBe(2 / 8000);

    context.sources[1]?.emitEnded();
    await expect(first).resolves.toBe(0.25);
    await expect(second).resolves.toBe(2 / 8000);
    await vi.waitFor(() => expect(engine.isPlaying()).toBe(false));
    expect(context.sources[0]?.disconnect).toHaveBeenCalledOnce();
    expect(context.sources[1]?.disconnect).toHaveBeenCalledOnce();
  });

  it("cancels active and queued playback, then closes playback resources on destroy", async () => {
    const engine = createAudioEngine(callbacks());
    const active = engine.play(source([9], "audio/wav"));
    const queued = engine.play(source([8], "audio/wav"));
    const context = FixtureAudioContext.instances[0];

    await vi.waitFor(() => expect(context.sources).toHaveLength(1));
    engine.clearQueue();
    await expect(queued).rejects.toThrow("Playback stopped");
    engine.stop();
    await expect(active).rejects.toThrow("Playback stopped");
    await vi.waitFor(() => expect(engine.isPlaying()).toBe(false));
    expect(context.sources[0]?.stop).toHaveBeenCalledOnce();
    expect(context.sources[0]?.disconnect).toHaveBeenCalledOnce();

    await engine.destroy();
    expect(context.close).toHaveBeenCalledOnce();
    await expect(engine.play(source([7], "audio/wav"))).rejects.toThrow("Audio engine destroyed");
  });

  it("captures, resamples, mutes, and releases the browser audio graph without duplicating start", async () => {
    const onCaptureData = vi.fn();
    const onVolumeLevel = vi.fn();
    const engine = createAudioEngine(callbacks({ onCaptureData, onVolumeLevel }));
    const stream = new FixtureStream();
    getUserMedia.mockResolvedValueOnce(stream);

    await engine.startCapture();
    const context = FixtureAudioContext.instances[0];
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        channelCount: 1,
        noiseSuppression: true,
        echoCancellation: true,
        autoGainControl: true,
      },
    });
    expect(context.mediaSource.connect).toHaveBeenCalledWith(context.processor);
    expect(context.processor.connect).toHaveBeenCalledWith(context.gain);
    expect(context.gain.connect).toHaveBeenCalledWith(context.destination);

    await engine.startCapture();
    expect(getUserMedia).toHaveBeenCalledOnce();

    context.processor.emit(new Float32Array([0.25, -0.25, 0.5, -0.5]));
    expect(onVolumeLevel).toHaveBeenLastCalledWith(Math.sqrt(0.15625) * 2);
    expect(onCaptureData).toHaveBeenCalledOnce();
    expect(onCaptureData.mock.lastCall?.[0]).toEqual(new Uint8Array([0, 32]));

    expect(engine.toggleMute()).toBe(true);
    expect(engine.isMuted()).toBe(true);
    expect(onVolumeLevel).toHaveBeenLastCalledWith(0);
    context.processor.emit(new Float32Array([1, 1, 1, 1]));
    expect(onCaptureData).toHaveBeenCalledOnce();

    expect(engine.toggleMute()).toBe(false);
    expect(engine.isMuted()).toBe(false);
    await engine.stopCapture();
    expect(stream.track.stop).toHaveBeenCalledOnce();
    expect(context.mediaSource.disconnect).toHaveBeenCalledOnce();
    expect(context.processor.disconnect).toHaveBeenCalledOnce();
    expect(context.gain.disconnect).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
    expect(onVolumeLevel).toHaveBeenLastCalledWith(0);
  });

  it("reports capture failures and closes the capture context when source wiring fails", async () => {
    const error = new Error("source wiring failed");
    const stream = new FixtureStream();
    FixtureAudioContext.captureSourceFailure = error;
    getUserMedia.mockResolvedValueOnce(stream);
    const engine = createAudioEngine(callbacks());

    await expect(engine.startCapture()).rejects.toThrow("source wiring failed");
    const captureContext = FixtureAudioContext.instances[0];
    expect(stream.track.stop).not.toHaveBeenCalled();
    expect(captureContext).toBeInstanceOf(FixtureAudioContext);
    expect(captureContext?.close).toHaveBeenCalledOnce();

    FixtureAudioContext.captureSourceFailure = null;
    await engine.initialize();
    const playbackContext = FixtureAudioContext.instances[1];
    expect(playbackContext).toBeInstanceOf(FixtureAudioContext);
    await engine.destroy();
    expect(playbackContext?.close).toHaveBeenCalledOnce();
  });
});
