import { EventEmitter } from "node:events";
import pino from "pino";
import { describe, expect, test } from "vitest";
import type { SessionOutboundMessage, SessionInboundMessage } from "../../messages.js";
import type {
  SpeechToTextProvider,
  StreamingTranscriptionSession,
} from "../../speech/speech-provider.js";
import { VoiceSession, type VoiceSessionHost } from "./voice-session.js";

const AUDIO = Buffer.from([0, 1, 2, 3]).toString("base64");

class DeterministicTranscriptionSession
  extends EventEmitter
  implements StreamingTranscriptionSession
{
  readonly requiredSampleRate = 16_000;
  readonly appended: Buffer[] = [];
  closeCount = 0;

  async connect(): Promise<void> {}

  appendPcm16(pcm16le: Buffer): void {
    this.appended.push(Buffer.from(pcm16le));
  }

  commit(): void {
    this.emit("committed", { segmentId: "segment-1", previousSegmentId: null });
    this.emit("transcript", {
      segmentId: "segment-1",
      transcript: "offline transcript",
      isFinal: true,
      language: "en",
      avgLogprob: -0.1,
    });
  }

  clear(): void {}

  close(): void {
    this.closeCount += 1;
  }
}

function createHost() {
  const emitted: SessionOutboundMessage[] = [];
  const spokenInput: Array<{ agentId: string; text: string }> = [];
  const host: VoiceSessionHost = {
    emit: (message) => emitted.push(message),
    async loadAgent() {
      throw new Error("voice lane does not load agents");
    },
    async reloadAgentSession() {
      throw new Error("voice lane does not reload agents");
    },
    async rewriteClosedAgentConfig() {},
    async sendSpokenInput(agentId, text) {
      spokenInput.push({ agentId, text });
    },
    async interruptAgentIfRunning() {},
    hasActiveAgentRun: () => false,
  };
  return { emitted, host, spokenInput };
}

function audioRequest(): Extract<SessionInboundMessage, { type: "voice_audio_chunk" }> {
  return {
    type: "voice_audio_chunk",
    audio: AUDIO,
    format: "audio/pcm;rate=16000;bits=16",
    isLast: true,
  };
}

describe("VoiceSession lane E audio lifecycle", () => {
  test("transcribes a complete offline audio segment and returns to idle without sending an agent prompt", async () => {
    const fixture = createHost();
    const transcription = new DeterministicTranscriptionSession();
    const stt: SpeechToTextProvider = {
      id: "lane-e-stt",
      createSession: () => transcription,
    };
    const voice = new VoiceSession({
      host: fixture.host,
      logger: pino({ level: "silent" }),
      sessionId: "lane-e-voice-success",
      tts: null,
      stt,
    });

    await voice.handleAudioChunk(audioRequest());

    expect(transcription.appended).toEqual([Buffer.from([0, 1, 2, 3])]);
    expect(fixture.emitted.map((message) => message.type)).toEqual([
      "activity_log",
      "transcription_result",
      "activity_log",
    ]);
    expect(fixture.emitted[0]).toMatchObject({
      type: "activity_log",
      payload: { type: "system", content: "Transcribing audio..." },
    });
    expect(fixture.emitted[1]).toMatchObject({
      type: "transcription_result",
      payload: {
        text: "offline transcript",
        language: "en",
        requestId: expect.any(String),
        format: "audio/wav",
        byteLength: 48,
      },
    });
    expect(fixture.emitted[2]).toMatchObject({
      type: "activity_log",
      payload: { type: "transcript", content: "offline transcript" },
    });
    expect(fixture.spokenInput).toEqual([]);
    expect(voice.hasDemand).toBe(false);
    await voice.cleanup();
    expect(transcription.closeCount).toBe(1);
  });

  test("surfaces a missing STT provider and clears the processing phase after failure", async () => {
    const fixture = createHost();
    const voice = new VoiceSession({
      host: fixture.host,
      logger: pino({ level: "silent" }),
      sessionId: "lane-e-voice-failure",
      tts: null,
      stt: null,
    });

    await expect(voice.handleAudioChunk(audioRequest())).rejects.toThrow("STT not configured");
    expect(fixture.emitted).toHaveLength(2);
    expect(fixture.emitted[0]).toMatchObject({
      type: "activity_log",
      payload: { type: "system", content: "Transcribing audio..." },
    });
    expect(fixture.emitted[1]).toMatchObject({
      type: "activity_log",
      payload: { type: "error", content: "Transcription error: STT not configured" },
    });
    expect(voice.hasDemand).toBe(false);
    await voice.cleanup();
  });

  test("rejects an invalid voice target before loading any agent", async () => {
    const fixture = createHost();
    const voice = new VoiceSession({
      host: fixture.host,
      logger: pino({ level: "silent" }),
      sessionId: "lane-e-voice-target",
      tts: null,
      stt: null,
    });

    await voice.handleSetVoiceMode(true, "not-a-uuid", "voice-target");

    expect(fixture.emitted).toEqual([
      {
        type: "set_voice_mode_response",
        payload: {
          requestId: "voice-target",
          enabled: false,
          agentId: null,
          accepted: false,
          error: "set_voice_mode: agentId must be a UUID",
        },
      },
    ]);
    expect(voice.hasDemand).toBe(false);
    await voice.cleanup();
  });
});
