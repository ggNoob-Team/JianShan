import { afterEach, describe, expect, it, vi } from "vitest";

import { SherpaOfflineRealtimeTranscriptionSession } from "./sherpa-offline-realtime-session.js";

function createDecoder(results: string[]): {
  sampleRate: number;
  calls: Buffer[];
  decode: (pcm16: Buffer, inputRate: number) => { text: string; isLowConfidence: boolean };
} {
  let index = 0;
  const calls: Buffer[] = [];
  return {
    sampleRate: 16000,
    calls,
    decode: (pcm16, inputRate) => {
      expect(inputRate).toBe(16000);
      calls.push(Buffer.from(pcm16));
      const text = results[Math.min(index, results.length - 1)] ?? "";
      index += 1;
      return { text, isLowConfidence: text.length === 0 };
    },
  };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("SherpaOfflineRealtimeTranscriptionSession lane W70h", () => {
  it("rejects operations before connect, throttles partial decoding, and force-commits the current segment", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-28T14:00:00.000Z"));
    const decoder = createDecoder(["hello", "hello", "hello world"]);
    const session = new SherpaOfflineRealtimeTranscriptionSession({
      decoder,
      minDecodeIntervalMs: 350,
    });
    const errors: string[] = [];
    const partials: Array<{ segmentId: string; transcript: string; isFinal: boolean }> = [];
    const finals: Array<{ segmentId: string; transcript: string; isFinal: boolean }> = [];
    const commits: Array<{ segmentId: string; previousSegmentId: string | null }> = [];
    session.on("error", (error) => errors.push(String(error)));
    session.on("transcript", (event) => {
      if (event.isFinal) finals.push(event);
      else partials.push(event);
    });
    session.on("committed", (event) => commits.push(event));

    session.appendPcm16(Buffer.from([1, 0]));
    session.commit();
    await settle();
    expect(errors).toEqual([
      "Error: Realtime transcription session not connected",
      "Error: Realtime transcription session not connected",
    ]);
    expect(decoder.calls).toEqual([]);

    await session.connect();
    expect(session.requiredSampleRate).toBe(16000);
    vi.setSystemTime(new Date("2026-12-28T14:00:01.000Z"));
    session.appendPcm16(Buffer.from([1, 0, 2, 0]));
    await settle();
    expect(decoder.calls).toEqual([Buffer.from([1, 0, 2, 0])]);
    expect(partials).toHaveLength(1);
    expect(partials[0].transcript).toBe("hello");
    expect(partials[0].segmentId).toMatch(/^[0-9a-f-]{36}$/i);

    session.appendPcm16(Buffer.from([3, 0]));
    await settle();
    expect(decoder.calls).toHaveLength(1);
    vi.setSystemTime(new Date("2026-12-28T14:00:01.351Z"));
    session.appendPcm16(Buffer.from([4, 0]));
    await settle();
    expect(decoder.calls).toHaveLength(2);
    expect(partials).toHaveLength(1);

    session.commit();
    await settle();
    expect(commits).toHaveLength(1);
    expect(commits[0].previousSegmentId).toBeNull();
    expect(commits[0].segmentId).toBe(finals[0].segmentId);
    expect(finals).toEqual([
      {
        segmentId: commits[0].segmentId,
        transcript: "hello world",
        isFinal: true,
      },
    ]);
  });

  it("clears buffered audio into a fresh segment, links committed segments, and ignores input after close", async () => {
    const decoder = createDecoder(["discarded", "kept"]);
    const session = new SherpaOfflineRealtimeTranscriptionSession({
      decoder,
      minDecodeIntervalMs: 0,
    });
    const commits: Array<{ segmentId: string; previousSegmentId: string | null }> = [];
    const finals: string[] = [];
    const errors: string[] = [];
    session.on("error", (error) => errors.push(String(error)));
    session.on("committed", (event) => commits.push(event));
    session.on("transcript", (event) => {
      if (event.isFinal) finals.push(event.transcript);
    });

    await session.connect();
    session.appendPcm16(Buffer.from([7, 0]));
    await settle();
    session.clear();
    session.appendPcm16(Buffer.from([8, 0]));
    session.commit();
    await settle();
    expect(decoder.calls).toEqual([Buffer.from([7, 0]), Buffer.from([8, 0]), Buffer.from([8, 0])]);
    expect(commits).toHaveLength(1);
    expect(commits[0].previousSegmentId).toBeNull();
    expect(finals).toEqual(["kept"]);

    session.appendPcm16(Buffer.from([9, 0]));
    session.close();
    session.appendPcm16(Buffer.from([10, 0]));
    session.commit();
    await settle();
    expect(decoder.calls).toHaveLength(4);
    expect(errors).toEqual([
      "Error: Realtime transcription session not connected",
      "Error: Realtime transcription session not connected",
    ]);
    expect(commits).toHaveLength(1);
    expect(finals).toEqual(["kept"]);
  });
});
