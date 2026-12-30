import { describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => {
  class FakeVad {
    public static readonly instances: FakeVad[] = [];
    public readonly configs: Array<Record<string, unknown>> = [];
    private readonly detection: boolean[];
    private accepted = 0;

    constructor(config: Record<string, unknown>, _bufferSizeInSeconds: number) {
      this.configs.push(config);
      this.detection = [];
      FakeVad.instances.push(this);
    }

    acceptWaveform(): void {
      this.accepted += 1;
    }

    isDetected(): boolean {
      return this.detection[this.accepted - 1] ?? false;
    }

    isEmpty(): boolean {
      return true;
    }

    flush(): void {}
    reset(): void {
      this.accepted = 0;
    }

    setDetection(sequence: boolean[]): void {
      this.detection.splice(0, this.detection.length, ...sequence);
    }
  }

  class FakeCircularBuffer {
    private readonly samples: number[] = [];

    constructor(public readonly capacity: number) {}

    push(samples: Float32Array): void {
      this.samples.push(...samples);
    }

    get(startIndex: number, count: number): Float32Array {
      return Float32Array.from(this.samples.slice(startIndex, startIndex + count));
    }

    pop(count: number): void {
      this.samples.splice(0, count);
    }

    size(): number {
      return this.samples.length;
    }

    head(): number {
      return 0;
    }

    reset(): void {
      this.samples.length = 0;
    }
  }

  return { FakeVad, FakeCircularBuffer };
});

vi.mock("./sherpa-onnx-node-loader.js", () => ({
  loadSherpaOnnxNode: () => ({
    Vad: native.FakeVad,
    CircularBuffer: native.FakeCircularBuffer,
  }),
}));

const { SherpaSileroVadSession } = await import("./silero-vad-session.js");

function pcmSamples(count: number): Buffer {
  const pcm = Buffer.alloc(count * 2);
  for (let index = 0; index < count; index += 1) {
    pcm.writeInt16LE(1000, index * 2);
  }
  return pcm;
}

describe("SherpaSileroVadSession lane W70i", () => {
  it("uses the native boundary substitute and confirms speech only after the configured windows", async () => {
    const session = new SherpaSileroVadSession({
      logger: { debug: () => undefined },
      config: {
        sampleRate: 1000,
        windowSize: 4,
        bufferSizeInSeconds: 2,
        confirmMs: 8,
        silenceMs: 8,
        threshold: 0.7,
        modelPath: "/tmp/offline-silero.onnx",
      },
    });
    const started: string[] = [];
    const stopped: string[] = [];
    const errors: string[] = [];
    session.on("speech_started", () => started.push("started"));
    session.on("speech_stopped", () => stopped.push("stopped"));
    session.on("error", (error) => errors.push(String(error)));

    session.appendPcm16(pcmSamples(4));
    expect(errors).toEqual(["Error: Turn detection session not connected"]);
    await session.connect();
    expect(session.requiredSampleRate).toBe(1000);
    const vad = native.FakeVad.instances.at(-1);
    if (!vad) throw new Error("native VAD was not constructed");
    vad.setDetection([true, true, true, false, false, false]);

    for (let index = 0; index < 7; index += 1) {
      session.appendPcm16(pcmSamples(4));
    }
    expect(started).toEqual(["started"]);
    expect(stopped).toEqual(["stopped"]);
    expect(errors).toEqual(["Error: Turn detection session not connected"]);
    expect(vad.configs[0]).toEqual({
      sileroVad: {
        model: "/tmp/offline-silero.onnx",
        threshold: 0.7,
        minSilenceDuration: 0.2,
        minSpeechDuration: 0.1,
        windowSize: 4,
      },
      sampleRate: 1000,
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    });
    session.close();
    expect(session.requiredSampleRate).toBe(1000);
  });

  it("flushes confirmed speech, discards unconfirmed speech, and resets native buffers during cleanup", async () => {
    const session = new SherpaSileroVadSession({
      logger: { debug: () => undefined },
      config: { sampleRate: 1000, windowSize: 4, confirmMs: 4, silenceMs: 4 },
    });
    const events: string[] = [];
    session.on("speech_started", () => events.push("started"));
    session.on("speech_stopped", () => events.push("stopped"));
    await session.connect();
    const vad = native.FakeVad.instances.at(-1);
    if (!vad) throw new Error("native VAD was not constructed");
    vad.setDetection([true, true, false, false]);
    for (let index = 0; index < 5; index += 1) {
      session.appendPcm16(pcmSamples(4));
    }
    session.flush();
    expect(events).toEqual(["started", "stopped"]);
    session.reset();
    session.close();
    session.reset();
    expect(events).toEqual(["started", "stopped"]);
  });
});
