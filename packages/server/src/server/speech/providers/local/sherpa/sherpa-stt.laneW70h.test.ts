import pino from "pino";
import { describe, expect, it } from "vitest";

import { SherpaOnnxStt } from "./sherpa-stt.js";
import type { SherpaSttDecoder } from "./sherpa-stt-decoder.js";

function wavBuffer(pcm16: Buffer, sampleRate: number): Buffer {
  const wav = Buffer.alloc(44 + pcm16.length);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + pcm16.length, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(pcm16.length, 40);
  pcm16.copy(wav, 44);
  return wav;
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("SherpaOnnxStt lane W70h", () => {
  it("buffers connected PCM sessions into ordered committed segments and resets after each commit", async () => {
    const calls: Array<{ pcm: Buffer; inputRate: number }> = [];
    const decoder: Pick<SherpaSttDecoder, "sampleRate" | "decode"> = {
      sampleRate: 16000,
      decode: (pcm, inputRate) => {
        calls.push({ pcm: Buffer.from(pcm), inputRate });
        return {
          text: calls.length === 1 ? "first" : "second",
          isLowConfidence: false,
        };
      },
    };
    const provider = new SherpaOnnxStt({ decoder }, pino({ level: "silent" }));
    const session = provider.createSession({ logger: pino({ level: "silent" }), language: "en" });
    const errors: string[] = [];
    const committed: Array<{ segmentId: string; previousSegmentId: string | null }> = [];
    const finals: Array<{ segmentId: string; transcript: string; isFinal: boolean }> = [];
    session.on("error", (error) => errors.push(String(error)));
    session.on("committed", (event) => committed.push(event));
    session.on("transcript", (event) => {
      if (event.isFinal) finals.push(event);
    });

    session.appendPcm16(Buffer.from([1, 0]));
    session.commit();
    expect(errors).toEqual([
      "Error: STT session not connected",
      "Error: STT session not connected",
    ]);
    await session.connect();
    session.appendPcm16(Buffer.from([1, 0, 2, 0]));
    session.commit();
    session.appendPcm16(Buffer.from([3, 0, 4, 0]));
    session.commit();
    await settle();

    expect(committed).toHaveLength(2);
    expect(committed[0].segmentId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(committed[1].segmentId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(committed[1].previousSegmentId).toBe(committed[0].segmentId);
    expect(calls).toEqual([
      { pcm: Buffer.from([1, 0, 2, 0]), inputRate: 16000 },
      { pcm: Buffer.from([3, 0, 4, 0]), inputRate: 16000 },
    ]);
    expect(finals).toEqual([
      { segmentId: committed[0].segmentId, transcript: "first", isFinal: true },
      { segmentId: committed[1].segmentId, transcript: "second", isFinal: true },
    ]);

    session.close();
    session.appendPcm16(Buffer.from([5, 0]));
    expect(errors.at(-1)).toBe("Error: STT session not connected");
  });

  it("parses WAV metadata, rejects unsupported formats, and surfaces decoder failures", async () => {
    const calls: Array<{ pcm: Buffer; inputRate: number }> = [];
    const decoder: Pick<SherpaSttDecoder, "sampleRate" | "decode"> = {
      sampleRate: 16000,
      decode: (pcm, inputRate) => {
        calls.push({ pcm: Buffer.from(pcm), inputRate });
        if (pcm[0] === 9) throw new Error("decoder failed");
        return { text: "wav transcript", isLowConfidence: false };
      },
    };
    const provider = new SherpaOnnxStt({ decoder }, pino({ level: "silent" }));
    const pcm = Buffer.from([1, 0, 2, 0, 3, 0]);

    await expect(
      provider.transcribeAudio(wavBuffer(pcm, 22050), "audio/wav"),
    ).resolves.toMatchObject({
      text: "wav transcript",
    });
    expect(calls).toEqual([{ pcm, inputRate: 22050 }]);
    await expect(provider.transcribeAudio(Buffer.from([1, 2]), "audio/mpeg")).rejects.toThrow(
      "Unsupported audio format for local STT: audio/mpeg",
    );
    await expect(
      provider.transcribeAudio(Buffer.from([9, 0]), "audio/pcm;rate=16000"),
    ).rejects.toThrow("decoder failed");
  });
});
