import { afterEach, expect, test } from "vitest";
import {
  encodeTerminalStreamFrame,
  TerminalStreamOpcode,
} from "@getpaseo/protocol/binary-frames/index";
import { z } from "zod";
import {
  DaemonClient,
  type DaemonTransport,
  type DaemonTransportFactory,
} from "./daemon-client.js";

type WireData = string | Uint8Array | ArrayBuffer;
interface Attempt {
  sent: WireData[];
  emitOpen(): void;
  emitMessage(data: unknown): void;
}

function makeTransport(): { factory: DaemonTransportFactory; attempts: Attempt[] } {
  const attempts: Attempt[] = [];
  const factory: DaemonTransportFactory = () => {
    const sent: WireData[] = [];
    const opens = new Set<() => void>();
    const messages = new Set<(data: unknown, binary: boolean) => void>();
    const transport: DaemonTransport = {
      send: (data) => {
        sent.push(data);
      },
      close: () => {},
      onOpen: (handler) => {
        opens.add(handler);
        return () => opens.delete(handler);
      },
      onClose: () => () => {},
      onError: () => () => {},
      onMessage: (handler) => {
        messages.add(handler);
        return () => messages.delete(handler);
      },
    };
    const attempt: Attempt = {
      sent,
      emitOpen: () => {
        for (const handler of opens) handler();
      },
      emitMessage: (data) => {
        const binary = typeof data !== "string";
        for (const handler of messages) handler(data, binary);
      },
    };
    attempts.push(attempt);
    return transport;
  };
  return { factory, attempts };
}

function session(payload: Record<string, unknown>): string {
  return JSON.stringify({ type: "session", message: payload });
}

function message(attempt: Attempt): Record<string, unknown> {
  const data = attempt.sent.at(-1);
  if (typeof data !== "string") throw new Error("Expected text frame");
  const frame = z.record(z.string(), z.unknown()).parse(JSON.parse(data));
  if (typeof frame.message !== "object" || frame.message === null)
    throw new Error("Expected session message");
  return z.record(z.string(), z.unknown()).parse(frame.message);
}

function requestId(value: Record<string, unknown>): string {
  return z.string().min(1).parse(value.requestId);
}

function reply(attempt: Attempt, type: string, id: string, payload: Record<string, unknown>): void {
  attempt.emitMessage(session({ type, payload: { ...payload, requestId: id } }));
}

const clients: DaemonClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0).toReversed()) await client.close();
});

async function connect(): Promise<{ client: DaemonClient; attempt: Attempt }> {
  const memory = makeTransport();
  const client = new DaemonClient({
    url: "ws://lane-g70h.test",
    clientId: "lane-g70h-client",
    reconnect: { enabled: false },
    transportFactory: memory.factory,
  });
  clients.push(client);
  const connected = client.connect();
  const attempt = memory.attempts[0];
  if (!attempt) throw new Error("Missing transport attempt");
  attempt.emitOpen();
  attempt.emitMessage(
    session({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "server-lane-g70h",
        hostname: null,
        version: "0.14.8",
        features: { ownedSubscriptions: true },
      },
    }),
  );
  await connected;
  return { client, attempt };
}

test("voice mode reports business failures while audio and dictation frames preserve wire fields", async () => {
  const { client, attempt } = await connect();
  const enabled = client.setVoiceMode(true, "agent-1");
  const enableRequest = message(attempt);
  expect(enableRequest).toMatchObject({
    type: "set_voice_mode",
    enabled: true,
    agentId: "agent-1",
  });
  const enableId = requestId(enableRequest);
  reply(attempt, "set_voice_mode_response", enableId, {
    enabled: true,
    agentId: "agent-1",
    accepted: true,
    error: null,
  });
  await expect(enabled).resolves.toMatchObject({ enabled: true, accepted: true });

  const rejected = client.setVoiceMode(false);
  const rejectRequest = message(attempt);
  const rejectId = requestId(rejectRequest);
  reply(attempt, "set_voice_mode_response", rejectId, {
    enabled: false,
    agentId: null,
    accepted: false,
    error: "voice unavailable",
    reasonCode: "missing_model",
  });
  await expect(rejected).rejects.toThrow("voice unavailable (missing_model)");

  await client.sendVoiceAudioChunk("base64-audio", "audio/pcm", true);
  expect(message(attempt)).toEqual({
    type: "voice_audio_chunk",
    audio: "base64-audio",
    format: "audio/pcm",
    isLast: true,
  });

  const started = client.startDictationStream("dictation-1", "audio/pcm");
  const startRequest = message(attempt);
  expect(startRequest).toEqual({
    type: "dictation_stream_start",
    dictationId: "dictation-1",
    format: "audio/pcm",
  });
  attempt.emitMessage(
    session({ type: "dictation_stream_ack", payload: { dictationId: "dictation-1", ackSeq: -1 } }),
  );
  await started;

  client.sendDictationStreamChunk("dictation-1", 0, "chunk-0", "audio/pcm");
  expect(message(attempt)).toEqual({
    type: "dictation_stream_chunk",
    dictationId: "dictation-1",
    seq: 0,
    audio: "chunk-0",
    format: "audio/pcm",
  });
  client.cancelDictationStream("dictation-1");
  expect(message(attempt)).toEqual({ type: "dictation_stream_cancel", dictationId: "dictation-1" });
});

test("terminal replay frames reach the public stream listener and release the owned subscription", async () => {
  const { client, attempt } = await connect();
  const events: string[] = [];
  const handle = client.observeTerminal(
    "terminal-replay",
    (event) => {
      if (event.type === "replay") events.push(event.replay.type);
    },
    { requestId: "terminal-replay-request" },
  );
  const subscribeRequest = message(attempt);
  expect(subscribeRequest).toMatchObject({
    type: "subscribe_terminal_request",
    terminalId: "terminal-replay",
    requestId: "terminal-replay-request",
  });
  reply(attempt, "subscribe_terminal_response", "terminal-replay-request", {
    terminalId: "terminal-replay",
    slot: 31,
    subscriptionId: "terminal-replay-subscription",
    error: null,
  });
  await expect(handle.ready).resolves.toMatchObject({
    terminalId: "terminal-replay",
    subscriptionId: "terminal-replay-subscription",
    slot: 31,
  });
  attempt.emitMessage(
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Restore,
      slot: 31,
      payload: new TextEncoder().encode("replayed"),
    }),
  );
  expect(events).toEqual(["begin", "data", "end"]);

  const releasing = handle.release();
  await Promise.resolve();
  const releaseRequest = message(attempt);
  expect(releaseRequest).toMatchObject({
    type: "subscription.release.request",
    subscriptionId: "terminal-replay-subscription",
  });
  const releaseId = requestId(releaseRequest);
  reply(attempt, "subscription.release.response", releaseId, {
    subscriptionId: "terminal-replay-subscription",
  });
  await releasing;
});
