import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  SpeechToTextProvider,
  StreamingTranscriptionCommittedEvent,
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
} from "../../speech/speech-provider.js";
import type {
  TurnDetectionProvider,
  TurnDetectionSession,
} from "../../speech/turn-detection-provider.js";
import { createVoiceTurnController } from "./voice-turn-controller.js";

class OfflineDetector extends EventEmitter implements TurnDetectionSession {
  public readonly requiredSampleRate: number;
  public readonly appended: Buffer[] = [];
  public connectCalls = 0;
  public resetCalls = 0;
  public closeCalls = 0;
  public connectError: Error | null = null;

  constructor(requiredSampleRate = 16000) {
    super();
    this.requiredSampleRate = requiredSampleRate;
  }

  async connect(): Promise<void> {
    this.connectCalls += 1;
    if (this.connectError) throw this.connectError;
  }

  appendPcm16(chunk: Buffer): void {
    this.appended.push(Buffer.from(chunk));
  }

  flush(): void {}

  reset(): void {
    this.resetCalls += 1;
  }

  close(): void {
    this.closeCalls += 1;
  }
}

class OfflineSttSession extends EventEmitter implements StreamingTranscriptionSession {
  public readonly requiredSampleRate: number;
  public readonly appended: Buffer[] = [];
  public connectCalls = 0;
  public closeCalls = 0;
  public commitCalls = 0;
  public appendError: Error | null = null;
  public commitError: Error | null = null;
  public connectError: Error | null = null;

  constructor(requiredSampleRate = 16000) {
    super();
    this.requiredSampleRate = requiredSampleRate;
  }

  async connect(): Promise<void> {
    this.connectCalls += 1;
    if (this.connectError) throw this.connectError;
  }

  appendPcm16(chunk: Buffer): void {
    if (this.appendError) throw this.appendError;
    this.appended.push(Buffer.from(chunk));
  }

  commit(): void {
    this.commitCalls += 1;
    if (this.commitError) throw this.commitError;
  }

  clear(): void {}

  close(): void {
    this.closeCalls += 1;
  }

  emitCommitted(event: StreamingTranscriptionCommittedEvent): void {
    this.emit("committed", event);
  }

  emitTranscript(event: StreamingTranscriptionEvent): void {
    this.emit("transcript", event);
  }

  emitError(error: unknown): void {
    this.emit("error", error);
  }
}

function createHarness(options?: {
  detectorRate?: number;
  sttRates?: number[];
  sttLanguage?: string;
  detector?: OfflineDetector;
}) {
  const detector = options?.detector ?? new OfflineDetector(options?.detectorRate);
  const sessions: OfflineSttSession[] = [];
  const languages: Array<string | undefined> = [];
  const sttRates = options?.sttRates ?? [16000];
  let nextSession = 0;
  const stt: SpeechToTextProvider = {
    id: "offline",
    createSession: (params) => {
      languages.push(params.language);
      const session = new OfflineSttSession(sttRates[nextSession] ?? sttRates.at(-1) ?? 16000);
      nextSession += 1;
      sessions.push(session);
      return session;
    },
  };
  const started: Array<Record<string, unknown>> = [];
  const stopped: Array<Record<string, unknown>> = [];
  const partials: Array<{ segmentId: string; transcript: string }> = [];
  const finals: Array<{
    segmentId: string;
    transcript: string;
    language?: string;
    avgLogprob?: number;
    isLowConfidence?: boolean;
    durationMs: number;
  }> = [];
  const errors: Error[] = [];
  const controller = createVoiceTurnController({
    logger: pino({ level: "silent" }),
    turnDetection: {
      id: "offline",
      createSession: () => detector,
    } satisfies TurnDetectionProvider,
    stt,
    sttLanguage: options?.sttLanguage,
    callbacks: {
      onSpeechStarted: async () => {
        started.push({ started: true });
      },
      onSpeechStopped: async () => {
        stopped.push({ stopped: true });
      },
      onPartialTranscript: async (input) => {
        partials.push(input);
      },
      onFinalTranscript: async (input) => {
        finals.push(input);
      },
      onError: (error) => errors.push(error),
    },
  });
  return { controller, detector, sessions, languages, started, stopped, partials, finals, errors };
}

function pcmBase64(sampleCount: number): string {
  const pcm = Buffer.alloc(sampleCount * 2, 0x11);
  return pcm.toString("base64");
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("voice turn controller offline state machine", () => {
  it("serializes detector transitions, filters filler partials, emits one meaningful partial, and commits a stopped turn", async () => {
    const harness = createHarness({ sttLanguage: "ja" });
    await harness.controller.start();
    expect(harness.languages).toEqual(["ja"]);
    expect(harness.detector.connectCalls).toBe(1);
    expect(harness.sessions[0].connectCalls).toBe(1);

    harness.detector.emit("speech_started");
    await settle();
    expect(harness.started).toEqual([{ started: true }]);
    await harness.controller.appendClientChunk({
      audioBase64: pcmBase64(80),
      format: "audio/pcm;rate=16000",
    });
    harness.sessions[0].emitTranscript({
      segmentId: "partial",
      transcript: " um ",
      isFinal: false,
    });
    harness.sessions[0].emitTranscript({
      segmentId: "partial",
      transcript: "ship",
      isFinal: false,
    });
    harness.sessions[0].emitTranscript({
      segmentId: "partial",
      transcript: "ship more",
      isFinal: false,
    });
    await settle();
    expect(harness.partials).toEqual([{ segmentId: "partial", transcript: "ship" }]);

    harness.detector.emit("speech_stopped");
    await settle();
    expect(harness.stopped).toEqual([{ stopped: true }]);
    expect(harness.detector.resetCalls).toBe(1);
    expect(harness.sessions[0].commitCalls).toBe(1);
    await harness.controller.stop();
    expect(harness.detector.closeCalls).toBe(1);
    expect(harness.sessions[0].closeCalls).toBe(1);
    expect(harness.errors).toEqual([]);
  });

  it("resamples detector and STT input independently and preserves committed segment order with metadata", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-28T10:00:00.000Z"));
    const harness = createHarness({ detectorRate: 16000, sttRates: [8000] });
    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settle();
    await harness.controller.appendClientChunk({
      audioBase64: pcmBase64(640),
      format: "audio/pcm;rate=32000",
    });
    expect(harness.detector.appended).toHaveLength(1);
    expect(harness.sessions[0].appended).toHaveLength(1);
    expect(harness.detector.appended[0].length).toBe(640);
    expect(harness.sessions[0].appended[0].length).toBe(320);

    vi.setSystemTime(new Date("2026-12-28T10:00:01.500Z"));
    harness.detector.emit("speech_stopped");
    await settle();
    harness.sessions[0].emitCommitted({ segmentId: "seg-a", previousSegmentId: null });
    harness.sessions[0].emitCommitted({ segmentId: "seg-b", previousSegmentId: "seg-a" });
    harness.sessions[0].emitTranscript({
      segmentId: "seg-b",
      transcript: " world ",
      isFinal: true,
      language: "en",
    });
    harness.sessions[0].emitTranscript({
      segmentId: "seg-a",
      transcript: " hello ",
      isFinal: true,
      language: "en",
    });
    await settle();

    expect(harness.finals).toEqual([
      {
        segmentId: "seg-a",
        transcript: "hello world",
        language: "en",
        durationMs: 1500,
      },
    ]);
    await harness.controller.stop();
  });

  it("fires a deterministic empty final after the controlled timeout and ignores finals after the turn has fired", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const harness = createHarness();
    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settle();
    harness.detector.emit("speech_stopped");
    await settle();
    harness.sessions[0].emitCommitted({ segmentId: "seg-timeout", previousSegmentId: null });
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    harness.sessions[0].emitTranscript({
      segmentId: "seg-timeout",
      transcript: "late",
      isFinal: true,
    });
    await settle();

    expect(harness.finals).toHaveLength(1);
    expect(harness.finals[0]).toMatchObject({
      segmentId: "seg-timeout",
      transcript: "",
    });
    await harness.controller.stop();
  });

  it("reconnects once after an STT error, closes the replacement on a second error, and reports both failures", async () => {
    const harness = createHarness({ sttRates: [16000, 16000] });
    await harness.controller.start();
    const first = harness.sessions[0];
    first.emitError(new Error("first stream failed"));
    await settle();
    expect(first.closeCalls).toBe(1);
    expect(harness.sessions).toHaveLength(2);
    expect(harness.sessions[1].connectCalls).toBe(1);
    expect(harness.errors.map((error) => error.message)).toEqual(["first stream failed"]);

    harness.sessions[1].emitError(new Error("replacement failed"));
    await settle();
    expect(harness.sessions[1].closeCalls).toBe(1);
    expect(harness.sessions).toHaveLength(2);
    expect(harness.errors.map((error) => error.message)).toEqual([
      "first stream failed",
      "replacement failed",
    ]);
    await harness.controller.stop();
  });

  it("does not forward audio while idle and reports append/commit failures without breaking the controller queue", async () => {
    const harness = createHarness();
    await harness.controller.appendClientChunk({
      audioBase64: pcmBase64(20),
      format: "audio/pcm;rate=16000",
    });
    expect(harness.detector.appended).toEqual([]);
    expect(harness.sessions).toEqual([]);

    await harness.controller.start();
    harness.detector.emit("speech_started");
    await settle();
    harness.sessions[0].appendError = new Error("append failed");
    await harness.controller.appendClientChunk({
      audioBase64: pcmBase64(20),
      format: "audio/pcm;rate=16000",
    });
    await settle();
    expect(harness.errors.map((error) => error.message)).toEqual(["append failed"]);

    harness.sessions[1].commitError = new Error("commit failed");
    harness.detector.emit("speech_stopped");
    await settle();
    expect(harness.errors.map((error) => error.message)).toEqual([
      "append failed",
      "commit failed",
    ]);
    await harness.controller.stop();
  });
});
