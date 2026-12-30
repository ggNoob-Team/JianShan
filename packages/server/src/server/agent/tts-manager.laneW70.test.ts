import { Readable } from "node:stream";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SessionOutboundMessage } from "../messages.js";
import type { TextToSpeechProvider } from "../speech/speech-provider.js";
import { TTSManager } from "./tts-manager.js";

type AudioOutputMessage = Extract<SessionOutboundMessage, { type: "audio_output" }>;

class TrackedStream extends Readable {
  public destroyCalls = 0;

  constructor(
    private readonly bytes: Buffer,
    private readonly gate?: Promise<void>,
  ) {
    super();
  }

  override async _read(): Promise<void> {
    if (this.gate) await this.gate;
    if (!this.destroyed) {
      this.push(this.bytes);
      this.push(null);
    }
  }

  override destroy(error?: Error): this {
    this.destroyCalls += 1;
    return super.destroy(error);
  }
}

function audioMessages(messages: SessionOutboundMessage[]): AudioOutputMessage[] {
  return messages.filter(
    (message): message is AudioOutputMessage => message.type === "audio_output",
  );
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("TTSManager offline playback state machine", () => {
  it("normalizes text, emits one complete audio frame, and waits for the matching playback acknowledgement", async () => {
    const calls: string[] = [];
    const manager = new TTSManager("tts-lane", pino({ level: "silent" }), {
      synthesizeSpeech: async (text) => {
        calls.push(text);
        return {
          stream: Readable.from([Buffer.from("ab"), Buffer.from("cd")]),
          format: "pcm;rate=24000",
        };
      },
    });
    const messages: SessionOutboundMessage[] = [];
    const abort = new AbortController();
    let outputId: string | null = null;
    let resolved = false;
    const playback = manager.generateAndWaitForPlayback(
      "  hello   world  ",
      (message) => {
        messages.push(message);
        if (message.type === "audio_output") outputId = message.payload.id;
      },
      abort.signal,
      true,
    );
    void playback.then(() => {
      resolved = true;
      return undefined;
    });

    await vi.waitFor(() => expect(outputId).toMatch(/^[0-9a-f-]+:0$/i));
    expect(resolved).toBe(false);
    expect(calls).toEqual(["hello world"]);
    expect(audioMessages(messages)).toHaveLength(1);
    expect(audioMessages(messages)[0]).toMatchObject({
      payload: {
        groupId: outputId!.split(":")[0],
        chunkIndex: 0,
        isLastChunk: true,
        audio: Buffer.from("abcd").toString("base64"),
        format: "pcm;rate=24000",
        isVoiceMode: true,
      },
    });

    manager.confirmAudioPlayed(`${outputId}:late-suffix`);
    await playback;
    expect(resolved).toBe(true);
    manager.confirmAudioPlayed(outputId!);
  });

  it("prefetches at most two segments but emits them in source order after each playback acknowledgement", async () => {
    const first = deferred();
    const second = deferred();
    const third = deferred();
    const gates = [first, second, third];
    const started: string[] = [];
    const streams: TrackedStream[] = [];
    const provider: TextToSpeechProvider = {
      synthesizeSpeech: async (text) => {
        started.push(text);
        const index = started.length - 1;
        await gates[index].promise;
        const stream = new TrackedStream(Buffer.from(text));
        streams.push(stream);
        return { stream, format: "pcm;rate=16000" };
      },
    };
    const manager = new TTSManager("tts-prefetch", pino({ level: "silent" }), provider);
    const messages: SessionOutboundMessage[] = [];
    const abort = new AbortController();
    const text = "first sentence. second sentence. third sentence.";
    const playback = manager.generateAndWaitForPlayback(
      text,
      (message) => messages.push(message),
      abort.signal,
      false,
    );

    await vi.waitFor(() => expect(started).toEqual(["first sentence.", "second sentence."]));
    first.resolve();
    await vi.waitFor(() => expect(audioMessages(messages)).toHaveLength(1));
    const firstId = audioMessages(messages)[0].payload.id;
    expect(audioMessages(messages)[0].payload.audio).toBe(
      Buffer.from("first sentence.").toString("base64"),
    );
    expect(started).toEqual(["first sentence.", "second sentence.", "third sentence."]);

    manager.confirmAudioPlayed(firstId);
    second.resolve();
    await vi.waitFor(() => expect(audioMessages(messages)).toHaveLength(2));
    expect(audioMessages(messages)[1].payload.audio).toBe(
      Buffer.from("second sentence.").toString("base64"),
    );
    await vi.waitFor(() =>
      expect(started).toEqual(["first sentence.", "second sentence.", "third sentence."]),
    );

    const secondId = audioMessages(messages)[1].payload.id;
    manager.confirmAudioPlayed(secondId);
    third.resolve();
    await vi.waitFor(() => expect(audioMessages(messages)).toHaveLength(3));
    const thirdId = audioMessages(messages)[2].payload.id;
    manager.confirmAudioPlayed(thirdId);
    await playback;
    expect(streams).toHaveLength(3);
    expect(streams.every((stream) => stream.destroyCalls >= 1)).toBe(true);
  });

  it("aborts playback, destroys the active stream, and cleans prefetched streams without emitting later audio", async () => {
    const firstGate = deferred();
    const secondGate = deferred();
    const streams: TrackedStream[] = [];
    let synthesisCount = 0;
    const provider: TextToSpeechProvider = {
      synthesizeSpeech: async (text) => {
        synthesisCount += 1;
        await (synthesisCount === 1 ? firstGate.promise : secondGate.promise);
        const stream = new TrackedStream(Buffer.from(text));
        streams.push(stream);
        return { stream, format: "pcm;rate=24000" };
      },
    };
    const manager = new TTSManager("tts-abort", pino({ level: "silent" }), provider);
    const messages: SessionOutboundMessage[] = [];
    const abort = new AbortController();
    const playback = manager.generateAndWaitForPlayback(
      "first sentence. second sentence.",
      (message) => messages.push(message),
      abort.signal,
      true,
    );

    await vi.waitFor(() => expect(synthesisCount).toBe(2));
    firstGate.resolve();
    await vi.waitFor(() => expect(audioMessages(messages)).toHaveLength(1));
    abort.abort();
    secondGate.resolve();
    await playback;
    await settle();
    expect(audioMessages(messages)).toHaveLength(1);
    expect(streams.length).toBeGreaterThanOrEqual(1);
    expect(streams.every((stream) => stream.destroyCalls >= 1)).toBe(true);
  });

  it("returns an explicit error for missing TTS and propagates synthesis failures without leaving playback state", async () => {
    const missing = new TTSManager("tts-missing", pino({ level: "silent" }), null);
    await expect(
      missing.generateAndWaitForPlayback("hello", () => {}, new AbortController().signal, false),
    ).rejects.toThrow("TTS not configured");

    const failed = new TTSManager("tts-failed", pino({ level: "silent" }), {
      synthesizeSpeech: async () => {
        throw new Error("provider unavailable");
      },
    });
    await expect(
      failed.generateAndWaitForPlayback("hello", () => {}, new AbortController().signal, false),
    ).rejects.toThrow("provider unavailable");
    failed.confirmAudioPlayed("unknown:0");
  });

  it("resolves cancellation and cleanup for pending playback, while cleanup rejects an unacknowledged session", async () => {
    const streamGate = deferred();
    const stream = new TrackedStream(Buffer.from("audio"), streamGate.promise);
    const manager = new TTSManager("tts-cleanup", pino({ level: "silent" }), {
      synthesizeSpeech: async () => ({ stream, format: "pcm;rate=24000" }),
    });
    const emitted: SessionOutboundMessage[] = [];
    const abort = new AbortController();
    const playback = manager.generateAndWaitForPlayback(
      "hello",
      (message) => emitted.push(message),
      abort.signal,
      false,
    );
    await settle();
    abort.abort();
    await playback;
    expect(emitted).toEqual([]);
    expect(stream.destroyCalls).toBeGreaterThanOrEqual(1);

    const unacknowledged = new TTSManager("tts-cleanup-2", pino({ level: "silent" }), {
      synthesizeSpeech: async () => ({ stream: Readable.from([Buffer.from("x")]), format: "pcm" }),
    });
    let unacknowledgedId: string | null = null;
    const pending = unacknowledged.generateAndWaitForPlayback(
      "hello",
      (message) => {
        if (message.type === "audio_output") unacknowledgedId = message.payload.id;
      },
      new AbortController().signal,
      false,
    );
    await vi.waitFor(() => expect(unacknowledgedId).toMatch(/^[0-9a-f-]+:0$/i));
    unacknowledged.cleanup();
    await expect(pending).rejects.toThrow("Session closed");
  });
});
