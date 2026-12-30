import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LocalSpeechWorkerClient,
  WorkerBackedSpeechToTextProvider,
  WorkerBackedTurnDetectionProvider,
} from "./worker-client.js";
import type {
  LocalSpeechWorkerRequest,
  LocalSpeechWorkerToParentMessage,
} from "./worker-protocol.js";
import { workerBytesToBuffer } from "./worker-bytes.js";

class OfflineWorker extends EventEmitter {
  public connected = true;
  public killed = false;
  public pid = 8401;
  public readonly stderr = new PassThrough();
  public readonly sent: LocalSpeechWorkerRequest[] = [];
  public disconnectCalls = 0;
  public killCalls = 0;

  send(message: LocalSpeechWorkerRequest, callback: (error: Error | null) => void): boolean {
    this.sent.push(message);
    queueMicrotask(() => callback(null));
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
}

function createClient() {
  const workers: OfflineWorker[] = [];
  const client = new LocalSpeechWorkerClient({
    logger: pino({ level: "silent" }),
    config: {
      modelsDir: "/tmp/lane-w70g-models",
      voiceSttModel: "voice-model",
      dictationSttModel: "dictation-model",
      voiceTtsModel: "tts-model",
    },
    requestTimeoutMs: 50,
    idleTtlMs: 10,
    forkWorker: () => {
      const worker = new OfflineWorker();
      workers.push(worker);
      return worker;
    },
  });
  return { client, workers };
}

function lastRequest(worker: OfflineWorker): LocalSpeechWorkerRequest {
  const request = worker.sent.at(-1);
  if (!request) throw new Error("expected worker request");
  return request;
}

async function tick(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("LocalSpeechWorkerClient lane W70g", () => {
  it("transcribes through the voice model and preserves the worker byte boundary", async () => {
    const { client, workers } = createClient();
    const source = Buffer.from([1, 2, 3, 4]);
    const pending = client.transcribeVoice(source, "audio/wav");
    const request = lastRequest(workers[0]);

    expect(request).toMatchObject({ type: "stt.transcribe", model: "voice", format: "audio/wav" });
    if (request.type !== "stt.transcribe") throw new Error("expected STT request");
    expect(workerBytesToBuffer(request.audio)).toEqual(source);
    workers[0].respond(request, {
      text: "offline result",
      language: "en",
      duration: 0.25,
      avgLogprob: -0.1,
    });

    await expect(pending).resolves.toEqual({
      text: "offline result",
      language: "en",
      duration: 0.25,
      avgLogprob: -0.1,
    });
    client.shutdown();
  });

  it("cleans a failed remote session and emits request errors to an observed session", async () => {
    const { client, workers } = createClient();
    const provider = new WorkerBackedSpeechToTextProvider(client, "voiceStt");
    const failedSession = provider.createSession({ logger: pino({ level: "silent" }) });
    const failedConnect = failedSession.connect();
    const create = lastRequest(workers[0]);
    workers[0].reject(create, "worker rejected session");
    await expect(failedConnect).rejects.toThrow("worker rejected session");

    const session = provider.createSession({ logger: pino({ level: "silent" }) });
    const errors: string[] = [];
    session.on("error", (error) => errors.push(String(error)));
    const connecting = session.connect();
    const reconnect = lastRequest(workers[0]);
    workers[0].respond(reconnect, { requiredSampleRate: 16000 });
    await connecting;

    session.appendPcm16(Buffer.from([5, 6]));
    const append = lastRequest(workers[0]);
    expect(append.type).toBe("session.append");
    workers[0].reject(append, "append rejected");
    await tick();
    expect(errors).toEqual(["Error: append rejected"]);
    session.close();
    workers[0].respond(lastRequest(workers[0]));
    client.shutdown();
  });

  it("keeps pre-connect operations deterministic and routes VAD commands and events", async () => {
    const { client, workers } = createClient();
    const stt = new WorkerBackedSpeechToTextProvider(client, "dictationStt").createSession({
      logger: pino({ level: "silent" }),
    });
    const preconnectErrors: string[] = [];
    stt.on("error", (error) => preconnectErrors.push(String(error)));
    stt.appendPcm16(Buffer.from([0, 0]));
    stt.commit();
    expect(preconnectErrors).toEqual([
      "Error: Local STT session not connected",
      "Error: Local STT session not connected",
    ]);

    const vad = new WorkerBackedTurnDetectionProvider(client).createSession({
      logger: pino({ level: "silent" }),
    });
    const vadEvents: string[] = [];
    vad.on("speech_started", () => vadEvents.push("started"));
    vad.on("speech_stopped", () => vadEvents.push("stopped"));
    const connecting = vad.connect();
    const create = lastRequest(workers[0]);
    if (create.type !== "session.create") throw new Error("expected VAD session create");
    workers[0].respond(create, { requiredSampleRate: 8000 });
    await connecting;
    expect(vad.requiredSampleRate).toBe(8000);
    vad.appendPcm16(Buffer.from([1, 0]));
    workers[0].respond(lastRequest(workers[0]));
    vad.flush();
    workers[0].respond(lastRequest(workers[0]));
    vad.reset();
    workers[0].respond(lastRequest(workers[0]));
    workers[0].emitWorkerMessage({ type: "session.speech_started", sessionId: create.sessionId });
    workers[0].emitWorkerMessage({ type: "session.speech_stopped", sessionId: create.sessionId });
    expect(vadEvents).toEqual(["started", "stopped"]);
    vad.close();
    workers[0].respond(lastRequest(workers[0]));
    client.shutdown();
  });

  it("rejects pending work on shutdown and prevents a late response from reviving it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { client, workers } = createClient();
    const pending = client.transcribeVoice(Buffer.from([7, 8]), "audio/pcm;rate=16000");
    const request = lastRequest(workers[0]);
    const rejection = pending.then(
      () => {
        throw new Error("transcription unexpectedly resolved");
      },
      (error: unknown) => error,
    );

    client.shutdown();
    await expect(rejection).resolves.toMatchObject({ message: "Local speech worker shut down" });
    workers[0].respond(request, { text: "late" });
    await vi.advanceTimersByTimeAsync(10);
    expect(workers[0].sent).toHaveLength(1);
    expect(workers[0].disconnectCalls).toBe(1);
    expect(workers[0].killCalls).toBe(1);
  });
});
