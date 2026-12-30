import pino from "pino";
import { afterEach, describe, expect, test } from "vitest";
import { SessionDelivery } from "../owned-subscriptions/index.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../../messages.js";
import { VoiceSessions } from "./index.js";

const deliveries: SessionDelivery[] = [];

afterEach(async () => {
  await Promise.all(deliveries.splice(0).map((delivery) => delivery.close()));
});

function createVoiceSessions() {
  const emitted: SessionOutboundMessage[] = [];
  const demand: boolean[] = [];
  const source = {};
  const delivery = new SessionDelivery((_socket, message) => {
    emitted.push(message);
  });
  delivery.attach(source, true);
  const voice = new VoiceSessions(
    {
      sessionId: "lane-e-voice",
      logger: pino({ level: "silent" }),
      host: {
        emit: (message) => emitted.push(message),
        async loadAgent() {
          throw new Error("Voice lane fixture does not load agents");
        },
        async reloadAgentSession() {
          throw new Error("Voice lane fixture does not reload agents");
        },
        async rewriteClosedAgentConfig() {},
        async sendSpokenInput() {
          throw new Error("Voice lane fixture does not send spoken input");
        },
        async interruptAgentIfRunning() {},
        hasActiveAgentRun: () => false,
      },
      stt: null,
      tts: null,
    },
    delivery,
    () => demand.push(voice.hasDemand),
  );
  deliveries.push(delivery);
  return { delivery, demand, emitted, source, voice };
}

async function dispatch(
  fixture: ReturnType<typeof createVoiceSessions>,
  message: Extract<SessionInboundMessage, { type: "set_voice_mode" | "abort_request" }>,
): Promise<void> {
  await fixture.delivery.request(fixture.source, message, () =>
    fixture.voice.handleMessage(message),
  );
}

describe("VoiceSessions lane E source state", () => {
  test("reports voice-mode startup failure through the source-owned response and releases demand", async () => {
    const fixture = createVoiceSessions();

    await dispatch(fixture, {
      type: "set_voice_mode",
      requestId: "voice-enable",
      enabled: true,
      agentId: "11111111-1111-4111-8111-111111111111",
    });

    expect(fixture.voice.hasDemand).toBe(false);
    expect(fixture.emitted).toEqual([
      {
        type: "set_voice_mode_response",
        payload: {
          requestId: "voice-enable",
          enabled: false,
          agentId: null,
          accepted: false,
          error: "Voice lane fixture does not load agents",
        },
      },
    ]);
    expect(fixture.demand.at(-1)).toBe(false);
  });

  test("reports dictation start failure without a provider and releases the source operation", async () => {
    const fixture = createVoiceSessions();
    const request: Extract<SessionInboundMessage, { type: "dictation_stream_start" }> = {
      type: "dictation_stream_start",
      dictationId: "dictation-lane-e",
      format: "audio/pcm;rate=16000;bits=16",
    };

    await fixture.delivery.request(fixture.source, request, () =>
      fixture.voice.handleMessage(request),
    );
    expect(fixture.emitted).toEqual([
      {
        type: "dictation_stream_error",
        payload: {
          dictationId: "dictation-lane-e",
          error: "Dictation STT not configured",
          retryable: false,
        },
      },
    ]);
    expect(fixture.voice.hasDemand).toBe(false);
    expect(fixture.demand.at(-1)).toBe(false);
  });
});
