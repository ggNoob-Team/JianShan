import pino from "pino";
import { describe, expect, it } from "vitest";

import {
  SherpaSttDecoder,
  type SherpaSttDecoderEngine,
  type SherpaSttStream,
} from "./sherpa-stt-decoder.js";

class BoundaryEngine implements SherpaSttDecoderEngine {
  public readonly sampleRate = 16000;
  public readonly accepted: Float32Array[] = [];
  public readonly freed: number[] = [];
  public failAt: "accept" | "decode" | "result" | null = null;
  private streamIndex = 0;
  private activeStreamId = -1;

  readonly recognizer = {
    decode: (_stream: SherpaSttStream): void => {
      if (this.failAt === "decode") throw new Error(`decode failed ${this.activeStreamId}`);
    },
    getResult: (_stream: SherpaSttStream): { text: string } => {
      if (this.failAt === "result") throw new Error(`result failed ${this.activeStreamId}`);
      return { text: `segment-${this.activeStreamId}` };
    },
  };

  createStream(): SherpaSttStream {
    const id = this.streamIndex;
    this.streamIndex += 1;
    this.activeStreamId = id;
    return { free: () => this.freed.push(id) };
  }

  acceptWaveform(_stream: SherpaSttStream, _sampleRate: number, samples: Float32Array): void {
    this.accepted.push(samples);
    if (this.failAt === "accept") throw new Error(`accept failed ${this.activeStreamId}`);
  }
}

function tone(samples: number, amplitude = 10000): Buffer {
  const pcm = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) {
    pcm.writeInt16LE(amplitude, index * 2);
  }
  return pcm;
}

describe("SherpaSttDecoder lane W70i", () => {
  it("applies bounded gain, frees native streams, and returns low confidence for whitespace results", () => {
    const engine = new BoundaryEngine();
    engine.recognizer.getResult = () => ({ text: "  " });
    const decoder = new SherpaSttDecoder({ engine }, pino({ level: "silent" }));

    expect(decoder.decode(tone(160), 16000)).toEqual({ text: "", isLowConfidence: true });
    expect(engine.accepted).toHaveLength(1);
    const peak = Math.max(...Array.from(engine.accepted[0]).map((value) => Math.abs(value)));
    expect(peak).toBeLessThan(0.601);
    expect(engine.freed).toEqual([0]);
  });

  it("frees a native stream when accept, decode, or result fails", () => {
    for (const failure of ["accept", "decode", "result"] as const) {
      const engine = new BoundaryEngine();
      engine.failAt = failure;
      const decoder = new SherpaSttDecoder({ engine }, pino({ level: "silent" }));
      expect(() => decoder.decode(tone(160), 16000)).toThrow(`${failure} failed 0`);
      expect(engine.freed).toEqual([0]);
    }
  });

  it("rejects malformed PCM at the resampling boundary before creating a native stream", () => {
    const engine = new BoundaryEngine();
    const decoder = new SherpaSttDecoder({ engine }, pino({ level: "silent" }));
    expect(() => decoder.decode(Buffer.from([1]), 8000)).toThrow(
      "PCM16 chunk byteLength must be even, got 1",
    );
    expect(engine.accepted).toEqual([]);
    expect(engine.freed).toEqual([]);
  });
});
