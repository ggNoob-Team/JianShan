import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  SpeechToTextProvider,
  StreamingTranscriptionSession,
} from "../speech/speech-provider.js";
import {
  DictationStreamManager,
  type DictationStreamOutboundMessage,
} from "./dictation-stream-manager.js";

class OfflineSession extends EventEmitter implements StreamingTranscriptionSession {
  public requiredSampleRate = 16000;
  public readonly appended: Buffer[] = [];
  public commitCalls = 0;
  public clearCalls = 0;
  public closeCalls = 0;
  public connected = false;
  public connectError: Error | null = null;
  public commitError: Error | null = null;

  async connect(): Promise<void> {
    if (this.connectError) throw this.connectError;
    this.connected = true;
  }

  appendPcm16(pcm16le: Buffer): void {
    this.appended.push(Buffer.from(pcm16le));
  }

  commit(): void {
    this.commitCalls += 1;
    if (this.commitError) throw this.commitError;
  }

  clear(): void {
    this.clearCalls += 1;
  }

  close(): void {
    this.closeCalls += 1;
    this.connected = false;
  }

  emitCommitted(segmentId: string): void {
    this.emit("committed", { segmentId, previousSegmentId: null });
  }

  emitTranscript(segmentId: string, transcript: string, isFinal: boolean): void {
    this.emit("transcript", { segmentId, transcript, isFinal });
  }

  emitFailure(error: Error | string): void {
    this.emit("error", error);
  }
}

class OfflineProvider implements SpeechToTextProvider {
  public readonly id = "offline";
  public readonly sessions: OfflineSession[] = [];
  public createError: Error | null = null;

  createSession(): StreamingTranscriptionSession {
    if (this.createError) throw this.createError;
    const session = new OfflineSession();
    this.sessions.push(session);
    return session;
  }
}

function pcmBase64(sampleCount: number, amplitude: number): string {
  const pcm = Buffer.alloc(sampleCount * 2);
  for (let index = 0; index < sampleCount; index += 1) {
    pcm.writeInt16LE(amplitude, index * 2);
  }
  return pcm.toString("base64");
}

function messagesOf(
  emitted: DictationStreamOutboundMessage[],
  type: DictationStreamOutboundMessage["type"],
): DictationStreamOutboundMessage[] {
  return emitted.filter((message) => message.type === type);
}

async function tick(): Promise<void> {
  await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

const originalDebugSetting = process.env.PASEO_DICTATION_DEBUG;

beforeEach(() => {
  process.env.PASEO_DICTATION_DEBUG = "false";
});

afterEach(() => {
  vi.useRealTimers();
  if (originalDebugSetting === undefined) {
    delete process.env.PASEO_DICTATION_DEBUG;
  } else {
    process.env.PASEO_DICTATION_DEBUG = originalDebugSetting;
  }
});

describe("DictationStreamManager offline stream state machine", () => {
  it("fails starts without a provider or with a provider construction error", async () => {
    const withoutProvider: DictationStreamOutboundMessage[] = [];
    const missing = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (message) => withoutProvider.push(message),
      sessionId: "missing-provider",
      stt: null,
    });
    await missing.handleStart("d-missing", "audio/pcm;rate=16000;bits=16");
    expect(withoutProvider).toEqual([
      {
        type: "dictation_stream_error",
        payload: {
          dictationId: "d-missing",
          error: "Dictation STT not configured",
          retryable: false,
        },
      },
    ]);
    expect(missing.hasDemand).toBe(false);

    const provider = new OfflineProvider();
    provider.createError = new Error("session factory failed");
    const construction: DictationStreamOutboundMessage[] = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (message) => construction.push(message),
      sessionId: "construction-error",
      stt: provider,
    });
    await manager.handleStart("d-construction", "audio/pcm;rate=16000;bits=16");
    expect(construction).toEqual([
      {
        type: "dictation_stream_error",
        payload: {
          dictationId: "d-construction",
          error: "session factory failed",
          retryable: false,
        },
      },
    ]);
    expect(manager.hasDemand).toBe(false);
  });

  it("buffers out-of-order audio, ignores duplicates, resamples at the STT boundary, and acknowledges contiguously", async () => {
    const provider = new OfflineProvider();
    const emitted: DictationStreamOutboundMessage[] = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (message) => emitted.push(message),
      sessionId: "ordering",
      stt: provider,
    });
    const format = "audio/pcm;rate=24000;bits=16";
    await manager.handleStart("d-order", format);
    const session = provider.sessions[0];
    expect(manager.hasDemand).toBe(true);
    expect(messagesOf(emitted, "dictation_stream_ack")).toEqual([
      { type: "dictation_stream_ack", payload: { dictationId: "d-order", ackSeq: -1 } },
    ]);

    await manager.handleChunk({
      dictationId: "d-order",
      seq: 1,
      audioBase64: pcmBase64(240, 500),
      format,
    });
    expect(session.appended).toHaveLength(0);
    expect(messagesOf(emitted, "dictation_stream_ack").at(-1)).toEqual({
      type: "dictation_stream_ack",
      payload: { dictationId: "d-order", ackSeq: -1 },
    });

    await manager.handleChunk({
      dictationId: "d-order",
      seq: 0,
      audioBase64: pcmBase64(240, 500),
      format,
    });
    expect(session.appended).toHaveLength(2);
    expect(session.appended.every((chunk) => chunk.length > 0 && chunk.length % 2 === 0)).toBe(
      true,
    );
    expect(messagesOf(emitted, "dictation_stream_ack").at(-1)).toEqual({
      type: "dictation_stream_ack",
      payload: { dictationId: "d-order", ackSeq: 1 },
    });

    await manager.handleChunk({
      dictationId: "d-order",
      seq: 0,
      audioBase64: pcmBase64(240, 500),
      format,
    });
    expect(session.appended).toHaveLength(2);
    expect(messagesOf(emitted, "dictation_stream_ack").at(-1)).toEqual({
      type: "dictation_stream_ack",
      payload: { dictationId: "d-order", ackSeq: 1 },
    });
    manager.handleCancel("d-order");
    expect(session.closeCalls).toBe(1);
    expect(manager.hasDemand).toBe(false);
  });

  it("commits loud tail audio and assembles final transcript in committed order", async () => {
    const provider = new OfflineProvider();
    const emitted: DictationStreamOutboundMessage[] = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (message) => emitted.push(message),
      sessionId: "loud-tail",
      stt: provider,
      autoCommitSeconds: 0.001,
      finalTimeoutMs: 25,
    });
    const format = "audio/pcm;rate=16000;bits=16";
    await manager.handleStart("d-loud", format);
    const session = provider.sessions[0];
    await manager.handleChunk({
      dictationId: "d-loud",
      seq: 0,
      audioBase64: pcmBase64(100, 1200),
      format,
    });
    expect(session.commitCalls).toBe(1);
    session.emitCommitted("seg-one");
    session.emitTranscript("seg-one", "first", true);

    await manager.handleChunk({
      dictationId: "d-loud",
      seq: 1,
      audioBase64: pcmBase64(100, 1400),
      format,
    });
    await manager.handleFinish("d-loud", 1);
    expect(session.commitCalls).toBe(2);
    expect(messagesOf(emitted, "dictation_stream_finish_accepted")).toHaveLength(1);

    session.emitCommitted("seg-two");
    session.emitTranscript("seg-two", "second", true);
    await tick();
    expect(messagesOf(emitted, "dictation_stream_partial").at(-1)).toEqual({
      type: "dictation_stream_partial",
      payload: { dictationId: "d-loud", text: "first second" },
    });
    expect(messagesOf(emitted, "dictation_stream_final")).toEqual([
      { type: "dictation_stream_final", payload: { dictationId: "d-loud", text: "first second" } },
    ]);
    expect(session.closeCalls).toBe(1);
    expect(manager.hasDemand).toBe(false);
  });

  it("clears a synthetic silence tail instead of committing it and finalizes an empty transcript", async () => {
    const provider = new OfflineProvider();
    const emitted: DictationStreamOutboundMessage[] = [];
    let idleCalls = 0;
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (message) => emitted.push(message),
      sessionId: "silence",
      stt: provider,
      autoCommitSeconds: 0.001,
      onIdle: () => {
        idleCalls += 1;
      },
    });
    const format = "audio/pcm;rate=16000;bits=16";
    await manager.handleStart("d-silence", format);
    const session = provider.sessions[0];
    await manager.handleChunk({
      dictationId: "d-silence",
      seq: 0,
      audioBase64: pcmBase64(100, 0),
      format,
    });
    expect(session.commitCalls).toBe(0);
    expect(session.clearCalls).toBe(1);

    await manager.handleFinish("d-silence", 0);
    await tick();
    expect(messagesOf(emitted, "dictation_stream_error")).toHaveLength(0);
    expect(messagesOf(emitted, "dictation_stream_final")).toEqual([
      { type: "dictation_stream_final", payload: { dictationId: "d-silence", text: "" } },
    ]);
    expect(session.closeCalls).toBe(1);
    expect(idleCalls).toBe(1);
  });

  it("fails fast for an empty finish, rejects format changes, and times out unresolved sequence gaps", async () => {
    const provider = new OfflineProvider();
    const emitted: DictationStreamOutboundMessage[] = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (message) => emitted.push(message),
      sessionId: "protocol-errors",
      stt: provider,
      finalTimeoutMs: 25,
    });
    await manager.handleStart("d-empty", "audio/pcm;rate=16000;bits=16");
    const emptySession = provider.sessions[0];
    await manager.handleFinish("d-empty", 0);
    expect(messagesOf(emitted, "dictation_stream_error").at(-1)).toEqual({
      type: "dictation_stream_error",
      payload: {
        dictationId: "d-empty",
        error: "Dictation finished (finalSeq=0) but no audio chunks were received",
        retryable: true,
      },
    });
    expect(emptySession.closeCalls).toBe(1);

    await manager.handleStart("d-format", "audio/pcm;rate=16000;bits=16");
    const formatSession = provider.sessions[1];
    await manager.handleChunk({
      dictationId: "d-format",
      seq: 0,
      audioBase64: pcmBase64(20, 500),
      format: "audio/pcm;rate=8000;bits=16",
    });
    await tick();
    expect(messagesOf(emitted, "dictation_stream_error").at(-1)).toEqual({
      type: "dictation_stream_error",
      payload: {
        dictationId: "d-format",
        error: "Mismatched dictation stream format: audio/pcm;rate=8000;bits=16",
        retryable: false,
      },
    });
    expect(formatSession.closeCalls).toBe(1);

    vi.useFakeTimers();
    await manager.handleStart("d-gap", "audio/pcm;rate=16000;bits=16");
    const gapSession = provider.sessions[2];
    await manager.handleChunk({
      dictationId: "d-gap",
      seq: 0,
      audioBase64: pcmBase64(20, 0),
      format: "audio/pcm;rate=16000;bits=16",
    });
    await manager.handleFinish("d-gap", 1);
    const accepted = messagesOf(emitted, "dictation_stream_finish_accepted").at(-1);
    expect(accepted).toEqual({
      type: "dictation_stream_finish_accepted",
      payload: { dictationId: "d-gap", timeoutMs: 1775 },
    });
    await vi.advanceTimersByTimeAsync(1775);
    expect(messagesOf(emitted, "dictation_stream_error").at(-1)).toEqual({
      type: "dictation_stream_error",
      payload: {
        dictationId: "d-gap",
        error: "Timed out waiting for final transcription",
        retryable: true,
      },
    });
    expect(gapSession.closeCalls).toBe(1);
  });

  it("recovers benign buffer-too-small final errors but cleans up other STT failures and commit failures", async () => {
    const provider = new OfflineProvider();
    const emitted: DictationStreamOutboundMessage[] = [];
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (message) => emitted.push(message),
      sessionId: "failures",
      stt: provider,
      autoCommitSeconds: 0,
    });
    const format = "audio/pcm;rate=16000;bits=16";
    await manager.handleStart("d-benign", format);
    const benign = provider.sessions[0];
    await manager.handleChunk({
      dictationId: "d-benign",
      seq: 0,
      audioBase64: pcmBase64(10, 800),
      format,
    });
    benign.emitTranscript("benign-segment", "kept", true);
    await manager.handleFinish("d-benign", 0);
    benign.emitFailure(new Error("buffer too small for decoder"));
    await tick();
    expect(messagesOf(emitted, "dictation_stream_error")).toHaveLength(0);
    expect(messagesOf(emitted, "dictation_stream_final")).toEqual([
      { type: "dictation_stream_final", payload: { dictationId: "d-benign", text: "kept" } },
    ]);

    await manager.handleStart("d-error", format);
    const failed = provider.sessions[1];
    failed.emitFailure(new Error("provider disconnected"));
    await tick();
    expect(messagesOf(emitted, "dictation_stream_error").at(-1)).toEqual({
      type: "dictation_stream_error",
      payload: {
        dictationId: "d-error",
        error: "provider disconnected",
        retryable: true,
      },
    });
    expect(failed.closeCalls).toBe(1);

    await manager.handleStart("d-commit-failure", format);
    const commitFailure = provider.sessions[2];
    commitFailure.commitError = new Error("commit failed");
    const beforeErrors = messagesOf(emitted, "dictation_stream_error").length;
    await manager.handleChunk({
      dictationId: "d-commit-failure",
      seq: 0,
      audioBase64: pcmBase64(10, 800),
      format,
    });
    await manager.handleFinish("d-commit-failure", 0);
    await tick();
    expect(messagesOf(emitted, "dictation_stream_error").length).toBe(beforeErrors + 1);
    expect(messagesOf(emitted, "dictation_stream_error").at(-1)).toEqual({
      type: "dictation_stream_error",
      payload: {
        dictationId: "d-commit-failure",
        error: "commit failed",
        retryable: true,
      },
    });
    expect(commitFailure.closeCalls).toBe(1);
  });

  it("ignores late connection events after cancellation and only becomes idle after the last stream closes", async () => {
    let releaseConnect!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseConnect = resolve;
    });
    class DelayedSession extends OfflineSession {
      override async connect(): Promise<void> {
        await gate;
        this.connected = true;
      }
    }
    const provider: SpeechToTextProvider = {
      id: "offline",
      createSession: () => new DelayedSession(),
    };
    const emitted: DictationStreamOutboundMessage[] = [];
    let idleCalls = 0;
    const manager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: (message) => emitted.push(message),
      sessionId: "cancel",
      stt: provider,
      onIdle: () => {
        idleCalls += 1;
      },
    });
    const starting = manager.handleStart("d-delayed", "audio/pcm;rate=16000;bits=16");
    manager.handleCancel("d-delayed");
    releaseConnect();
    await starting;
    expect(emitted).toEqual([]);
    expect(manager.hasDemand).toBe(false);
    expect(idleCalls).toBe(1);

    const secondProvider = new OfflineProvider();
    const secondManager = new DictationStreamManager({
      logger: pino({ level: "silent" }),
      emit: () => {},
      sessionId: "idle-count",
      stt: secondProvider,
      onIdle: () => {
        idleCalls += 1;
      },
    });
    await secondManager.handleStart("one", "audio/pcm;rate=16000;bits=16");
    await secondManager.handleStart("two", "audio/pcm;rate=16000;bits=16");
    secondManager.handleCancel("one");
    expect(idleCalls).toBe(1);
    secondManager.handleCancel("two");
    expect(idleCalls).toBe(2);
  });
});
