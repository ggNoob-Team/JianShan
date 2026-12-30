import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { SessionDelivery } from "../owned-subscriptions/index.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import type {
  SpeechToTextProvider,
  StreamingTranscriptionSession,
} from "../../speech/speech-provider.js";
import { VoiceSessions } from "./index.js";

class DictationFixtureSession extends EventEmitter implements StreamingTranscriptionSession {
  readonly requiredSampleRate = 16_000;
  readonly appended: Buffer[] = [];
  closeCount = 0;

  async connect(): Promise<void> {}
  appendPcm16(chunk: Buffer): void {
    this.appended.push(Buffer.from(chunk));
  }
  commit(): void {}
  clear(): void {}
  close(): void {
    this.closeCount += 1;
  }
}

const deliveries: SessionDelivery[] = [];

afterEach(async () => {
  await Promise.all(deliveries.splice(0).map((delivery) => delivery.close()));
});

function createFixture() {
  const emitted: SessionOutboundMessage[] = [];
  const source = {};
  const transcription = new DictationFixtureSession();
  const stt: SpeechToTextProvider = {
    id: "lane-e-dictation-stt",
    createSession: () => transcription,
  };
  const delivery = new SessionDelivery((_source, message) => {
    emitted.push(message);
  });
  delivery.attach(source, true);
  const demand: boolean[] = [];
  const voice = new VoiceSessions(
    {
      sessionId: "lane-e-dictation",
      logger: pino({ level: "silent" }),
      host: {
        emit: (message) => emitted.push(message),
        async loadAgent() {
          throw new Error("dictation fixture does not load agents");
        },
        async reloadAgentSession() {
          throw new Error("dictation fixture does not reload agents");
        },
        async rewriteClosedAgentConfig() {},
        async sendSpokenInput() {
          throw new Error("dictation fixture does not send spoken input");
        },
        async interruptAgentIfRunning() {},
        hasActiveAgentRun: () => false,
      },
      stt: null,
      tts: null,
      dictation: { stt },
    },
    delivery,
    () => demand.push(voice.hasDemand),
  );
  deliveries.push(delivery);
  return { demand, delivery, emitted, source, transcription, voice };
}

async function dispatch(
  fixture: ReturnType<typeof createFixture>,
  message: Extract<
    SessionInboundMessage,
    { type: "dictation_stream_start" | "dictation_stream_chunk" | "dictation_stream_cancel" }
  >,
): Promise<void> {
  await fixture.delivery.request(fixture.source, message, () =>
    fixture.voice.handleMessage(message),
  );
}

describe("VoiceSessions lane E dictation routing", () => {
  test("routes start and ordered chunks to the dictation provider, then cancels and releases demand", async () => {
    const fixture = createFixture();
    const format = "audio/pcm;rate=16000;bits=16";

    await dispatch(fixture, {
      type: "dictation_stream_start",
      dictationId: "dictation-lane-e",
      format,
    });
    await dispatch(fixture, {
      type: "dictation_stream_chunk",
      dictationId: "dictation-lane-e",
      seq: 0,
      audio: Buffer.from([1, 2, 3, 4]).toString("base64"),
      format,
    });

    expect(fixture.emitted).toEqual([
      { type: "dictation_stream_ack", payload: { dictationId: "dictation-lane-e", ackSeq: -1 } },
      { type: "dictation_stream_ack", payload: { dictationId: "dictation-lane-e", ackSeq: 0 } },
    ]);
    expect(fixture.transcription.appended).toEqual([Buffer.from([1, 2, 3, 4])]);
    expect(fixture.voice.hasDemand).toBe(true);

    await dispatch(fixture, {
      type: "dictation_stream_cancel",
      dictationId: "dictation-lane-e",
    });
    await fixture.delivery.close();

    expect(fixture.voice.hasDemand).toBe(false);
    expect(fixture.demand.at(-1)).toBe(false);
    expect(fixture.transcription.closeCount).toBe(1);
    expect(fixture.emitted).toHaveLength(2);
  });

  test("reports a chunk for an unknown stream without retaining a source operation", async () => {
    const fixture = createFixture();
    const format = "audio/pcm;rate=16000;bits=16";

    await dispatch(fixture, {
      type: "dictation_stream_chunk",
      dictationId: "missing-dictation",
      seq: 0,
      audio: Buffer.from([9, 8]).toString("base64"),
      format,
    });
    await fixture.delivery.close();

    expect(fixture.emitted).toEqual([
      {
        type: "dictation_stream_error",
        payload: {
          dictationId: "missing-dictation",
          error: "Dictation stream not started",
          retryable: true,
        },
      },
    ]);
    expect(fixture.voice.hasDemand).toBe(false);
    expect(fixture.transcription.appended).toEqual([]);
  });
});
