import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LocalSpeechWorkerClient,
  WorkerBackedSpeechToTextProvider,
  WorkerBackedTextToSpeechProvider,
  WorkerBackedTurnDetectionProvider,
} from "./worker-client.js";
import type {
  LocalSpeechWorkerRequest,
  LocalSpeechWorkerToParentMessage,
} from "./worker-protocol.js";
import { bufferToWorkerBytes, workerBytesToBuffer } from "./worker-bytes.js";

class OfflineWorker extends EventEmitter {
  public connected = true;
  public killed = false;
  public pid = 7010;
  public readonly stderr = new PassThrough();
  public readonly sent: LocalSpeechWorkerRequest[] = [];
  public disconnectCalls = 0;
  public killCalls = 0;
  public sendError: Error | null = null;

  send(message: LocalSpeechWorkerRequest, callback: (error: Error | null) => void): boolean {
    this.sent.push(message);
    const error = this.sendError;
    this.sendError = null;
    queueMicrotask(() => callback(error));
    return true;
  }

  disconnect(): void {
    this.disconnectCalls += 1;
    this.connected = false;
  }

  kill(): boolean {
    this.killCalls += 1;
    this.killed = true;
    this.connected = false;
    return true;
  }

  respond(request: LocalSpeechWorkerRequest, result?: unknown): void {
    this.emit("message", {
      type: "response",
      requestId: request.requestId,
      ok: true,
      result,
    } satisfies LocalSpeechWorkerToParentMessage);
  }

  reject(request: LocalSpeechWorkerRequest, error: string): void {
    this.emit("message", {
      type: "response",
      requestId: request.requestId,
      ok: false,
      error,
    } satisfies LocalSpeechWorkerToParentMessage);
  }

  emitWorkerMessage(message: LocalSpeechWorkerToParentMessage): void {
    this.emit("message", message);
  }

  exit(code: number | null, signal: NodeJS.Signals | null): void {
    this.connected = false;
    this.emit("close", code, signal);
  }
}

function createClient(options?: { requestTimeoutMs?: number; idleTtlMs?: number }) {
  const workers: OfflineWorker[] = [];
  const client = new LocalSpeechWorkerClient({
    logger: pino({ level: "silent" }),
    config: {
      modelsDir: "/offline/models",
      voiceSttModel: "voice-model",
      dictationSttModel: "dictation-model",
      voiceTtsModel: "tts-model",
    },
    requestTimeoutMs: options?.requestTimeoutMs ?? 100,
    idleTtlMs: options?.idleTtlMs ?? 25,
    forkWorker: () => {
      const worker = new OfflineWorker();
      workers.push(worker);
      return worker;
    },
  });
  return { client, workers };
}

async function tick(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function lastRequest(worker: OfflineWorker): LocalSpeechWorkerRequest {
  const request = worker.sent.at(-1);
  if (!request) throw new Error("expected a worker request");
  return request;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("LocalSpeechWorkerClient offline state machine", () => {
  it("connects one shared transcription session, forwards commands, and routes every event", async () => {
    const { client, workers } = createClient();
    const session = new WorkerBackedSpeechToTextProvider(client, "dictationStt").createSession({
      logger: pino({ level: "silent" }),
      language: "en",
    });
    const events: string[] = [];
    session.on("committed", ({ segmentId }) => events.push(`committed:${segmentId}`));
    session.on("transcript", ({ segmentId, transcript, isFinal }) =>
      events.push(`transcript:${segmentId}:${transcript}:${isFinal}`),
    );
    session.on("error", (error) => events.push(`error:${String(error)}`));

    const connecting = session.connect();
    expect(workers).toHaveLength(1);
    const create = lastRequest(workers[0]);
    expect(create).toMatchObject({ type: "session.create", kind: "dictationStt" });
    if (create.type !== "session.create") throw new Error("expected session.create");
    workers[0].respond(create, { requiredSampleRate: 16000 });
    await connecting;
    expect(session.requiredSampleRate).toBe(16000);

    session.appendPcm16(Buffer.from([1, 0, 2, 0]));
    const append = lastRequest(workers[0]);
    expect(append.type).toBe("session.append");
    if (append.type !== "session.append") throw new Error("expected session.append");
    expect(workerBytesToBuffer(append.audio)).toEqual(Buffer.from([1, 0, 2, 0]));
    workers[0].respond(append);
    session.commit();
    const commit = lastRequest(workers[0]);
    expect(commit.type).toBe("session.commit");
    workers[0].respond(commit);
    session.clear();
    const clear = lastRequest(workers[0]);
    expect(clear.type).toBe("session.clear");
    workers[0].respond(clear);

    const sessionId = create.type === "session.create" ? create.sessionId : "";
    workers[0].emitWorkerMessage({
      type: "session.committed",
      sessionId,
      payload: { segmentId: "seg-1", previousSegmentId: null },
    });
    workers[0].emitWorkerMessage({
      type: "session.transcript",
      sessionId,
      payload: { segmentId: "seg-1", transcript: "hello", isFinal: true },
    });
    workers[0].emitWorkerMessage({ type: "session.error", sessionId, error: "decoder failed" });
    expect(events).toEqual([
      "committed:seg-1",
      "transcript:seg-1:hello:true",
      "error:Error: decoder failed",
    ]);

    session.close();
    const close = lastRequest(workers[0]);
    expect(close.type).toBe("session.close");
    workers[0].respond(close);
    await tick();
    expect(workers[0].sent.filter((request) => request.type === "session.create")).toHaveLength(1);
    client.shutdown();
  });

  it("coalesces concurrent connect calls and sets the worker-provided sample rate", async () => {
    const { client, workers } = createClient();
    const session = new WorkerBackedSpeechToTextProvider(client, "voiceStt").createSession({
      logger: pino({ level: "silent" }),
    });

    const first = session.connect();
    const second = session.connect();
    expect(workers[0].sent.filter((request) => request.type === "session.create")).toHaveLength(1);
    const create = lastRequest(workers[0]);
    workers[0].respond(create, { requiredSampleRate: 24000 });
    await Promise.all([first, second]);

    expect(session.requiredSampleRate).toBe(24000);
    expect(workers[0].sent.filter((request) => request.type === "session.create")).toHaveLength(1);
    client.shutdown();
  });

  it("surfaces worker response failures and asynchronous send failures on the session error channel", async () => {
    const { client, workers } = createClient();
    const session = new WorkerBackedSpeechToTextProvider(client, "voiceStt").createSession({
      logger: pino({ level: "silent" }),
    });
    const connecting = session.connect();
    const create = lastRequest(workers[0]);
    workers[0].reject(create, "model unavailable");
    await expect(connecting).rejects.toThrow("model unavailable");

    const second = new WorkerBackedSpeechToTextProvider(client, "voiceStt").createSession({
      logger: pino({ level: "silent" }),
    });
    const errors: string[] = [];
    second.on("error", (error) => errors.push(String(error)));
    const reconnecting = second.connect();
    const reconnect = lastRequest(workers[0]);
    workers[0].respond(reconnect, { requiredSampleRate: 16000 });
    await reconnecting;

    workers[0].sendError = new Error("IPC pipe closed");
    second.appendPcm16(Buffer.from([3, 0]));
    await tick();
    expect(errors).toEqual(["Error: IPC pipe closed"]);
    client.shutdown();
  });

  it("times out a stuck request without allowing a late response to resolve it", async () => {
    vi.useFakeTimers();
    const { client, workers } = createClient({ requestTimeoutMs: 20 });
    const pending = new WorkerBackedTextToSpeechProvider(client).synthesizeSpeech("stuck");
    const request = lastRequest(workers[0]);
    const timedOut = pending.then(
      () => {
        throw new Error("the stuck request unexpectedly resolved");
      },
      (error: unknown) => error,
    );

    await vi.advanceTimersByTimeAsync(20);
    await expect(timedOut).resolves.toMatchObject({
      message: "Local speech worker request timed out: tts.synthesize",
    });
    workers[0].respond(request, {
      audio: bufferToWorkerBytes(Buffer.from([9, 8])),
      format: "audio/pcm;rate=16000",
    });
    expect(workers[0].sent).toHaveLength(1);
    client.shutdown();
  });

  it("rejects pending work, reports active sessions, and clears state after an unexpected worker exit", async () => {
    const { client, workers } = createClient();
    const session = new WorkerBackedSpeechToTextProvider(client, "dictationStt").createSession({
      logger: pino({ level: "silent" }),
    });
    const errors: string[] = [];
    session.on("error", (error) => errors.push(String(error)));
    const connecting = session.connect();
    const request = lastRequest(workers[0]);
    workers[0].stderr.emit("data", "native decoder exploded\n");
    workers[0].exit(3, null);

    await expect(connecting).rejects.toThrow(
      "Local speech worker exited (code 3) while handling session.create (dictationStt). Last stderr: native decoder exploded",
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("Local speech worker exited (code 3)");
    expect(errors[0]).toContain("native decoder exploded");
    expect(request.type).toBe("session.create");

    const retry = new WorkerBackedTextToSpeechProvider(client).synthesizeSpeech("retry");
    expect(workers).toHaveLength(2);
    const retryRequest = lastRequest(workers[1]);
    workers[1].respond(retryRequest, {
      audio: bufferToWorkerBytes(Buffer.from([4, 5, 6])),
      format: "audio/pcm;rate=24000",
    });
    const result = await retry;
    expect(result.format).toBe("audio/pcm;rate=24000");
    const chunks: Buffer[] = [];
    for await (const chunk of result.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    expect(Buffer.concat(chunks)).toEqual(Buffer.from([4, 5, 6]));
    client.shutdown();
  });

  it("does not report intentional shutdown as a crash and respawns after idle expiry", async () => {
    vi.useFakeTimers();
    const { client, workers } = createClient({ idleTtlMs: 10 });
    const first = new WorkerBackedTextToSpeechProvider(client).synthesizeSpeech("first");
    const firstRequest = lastRequest(workers[0]);
    workers[0].respond(firstRequest, {
      audio: bufferToWorkerBytes(Buffer.from([1])),
      format: "audio/pcm;rate=16000",
    });
    await first;
    await vi.advanceTimersByTimeAsync(10);
    expect(workers[0].killed).toBe(true);
    expect(workers[0].disconnectCalls).toBe(1);
    expect(workers[0].killCalls).toBe(1);

    const second = new WorkerBackedTextToSpeechProvider(client).synthesizeSpeech("second");
    expect(workers).toHaveLength(2);
    const secondRequest = lastRequest(workers[1]);
    workers[1].respond(secondRequest, {
      audio: bufferToWorkerBytes(Buffer.from([2])),
      format: "audio/pcm;rate=16000",
    });
    await second;
    client.shutdown();
    expect(workers[1].killed).toBe(true);
  });

  it("forwards VAD commands and events through the same client", async () => {
    const { client, workers } = createClient();
    const vad = new WorkerBackedTurnDetectionProvider(client).createSession({
      logger: pino({ level: "silent" }),
    });
    const events: string[] = [];
    vad.on("speech_started", () => events.push("started"));
    vad.on("speech_stopped", () => events.push("stopped"));
    vad.on("error", (error) => events.push(String(error)));

    const connecting = vad.connect();
    const create = lastRequest(workers[0]);
    expect(create).toMatchObject({ type: "session.create", kind: "vad" });
    if (create.type !== "session.create") throw new Error("expected VAD create");
    workers[0].respond(create, { requiredSampleRate: 16000 });
    await connecting;
    vad.appendPcm16(Buffer.from([0, 0]));
    workers[0].respond(lastRequest(workers[0]));
    vad.flush();
    workers[0].respond(lastRequest(workers[0]));
    vad.reset();
    workers[0].respond(lastRequest(workers[0]));

    workers[0].emitWorkerMessage({ type: "session.speech_started", sessionId: create.sessionId });
    workers[0].emitWorkerMessage({ type: "session.speech_stopped", sessionId: create.sessionId });
    workers[0].emitWorkerMessage({
      type: "session.error",
      sessionId: create.sessionId,
      error: "VAD error",
    });
    expect(events).toEqual(["started", "stopped", "Error: VAD error"]);
    vad.close();
    workers[0].respond(lastRequest(workers[0]));
    client.shutdown();
  });
});
