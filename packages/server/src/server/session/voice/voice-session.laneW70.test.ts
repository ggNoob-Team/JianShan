import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import type { ManagedAgent } from "../../agent/agent-manager.js";
import type { VoiceCallerContext, VoiceSpeakHandler } from "../../voice-types.js";
import type { SessionOutboundMessage } from "../../messages.js";
import type {
  SpeechToTextProvider,
  StreamingTranscriptionSession,
} from "../../speech/speech-provider.js";
import type {
  TurnDetectionProvider,
  TurnDetectionSession,
} from "../../speech/turn-detection-provider.js";
import type { SpeechReadinessSnapshot } from "../../speech/speech-runtime.js";
import { VoiceSession, type VoiceSessionHost } from "./voice-session.js";

const AGENT_ONE = "11111111-1111-4111-8111-111111111111";
const AGENT_TWO = "22222222-2222-4222-8222-222222222222";

class OfflineDetector extends EventEmitter implements TurnDetectionSession {
  public readonly requiredSampleRate = 16000;
  public connectCalls = 0;
  public closeCalls = 0;

  async connect(): Promise<void> {
    this.connectCalls += 1;
  }

  appendPcm16(): void {}
  flush(): void {}
  reset(): void {}

  close(): void {
    this.closeCalls += 1;
  }
}

class OfflineSttSession extends EventEmitter implements StreamingTranscriptionSession {
  public readonly requiredSampleRate = 16000;
  public connectCalls = 0;
  public closeCalls = 0;
  public commitCalls = 0;

  async connect(): Promise<void> {
    this.connectCalls += 1;
  }

  appendPcm16(): void {}

  commit(): void {
    this.commitCalls += 1;
  }

  clear(): void {}

  close(): void {
    this.closeCalls += 1;
  }
}

function createManagedAgent(id: string, systemPrompt: string | undefined): ManagedAgent {
  const now = new Date("2026-12-28T10:00:00.000Z");
  return {
    lifecycle: "closed",
    provider: "offline",
    activeForegroundTurnId: null,
    session: null,
    id,
    cwd: "/tmp/voice-lane",
    capabilities: {
      supportsStreaming: false,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    config: { provider: "offline", cwd: "/tmp/voice-lane", systemPrompt },
    createdAt: now,
    updatedAt: now,
    availableModes: [],
    currentModeId: null,
    pendingPermissions: new Map(),
    bufferedPermissionResolutions: new Map(),
    inFlightPermissionResponses: new Set(),
    policyAnsweredPermissions: new Set(),
    pendingTurnClaim: null,
    persistence: null,
    lastUserMessageAt: null,
    activeTurnId: null,
    activeTurnStartedAt: null,
    attention: { requiresAttention: false },
    foregroundTurnWaiters: new Set(),
    finalizedForegroundTurnIds: new Set(),
    unsubscribeSession: null,
    labels: {},
    metadata: {},
  };
}

interface VoiceHarness {
  voice: VoiceSession;
  host: VoiceSessionHost & { emitted: SessionOutboundMessage[] };
  detector: OfflineDetector;
  sttSessions: OfflineSttSession[];
  reloads: Array<{ agentId: string; systemPrompt?: string }>;
  registeredSpeak: Map<string, VoiceSpeakHandler>;
  registeredContexts: Map<string, VoiceCallerContext>;
  unregisteredSpeak: string[];
  unregisteredContexts: string[];
}

function createHarness(options?: { readiness?: () => SpeechReadinessSnapshot }): VoiceHarness {
  const emitted: SessionOutboundMessage[] = [];
  const reloads: Array<{ agentId: string; systemPrompt?: string }> = [];
  const registeredSpeak = new Map<string, VoiceSpeakHandler>();
  const registeredContexts = new Map<string, VoiceCallerContext>();
  const unregisteredSpeak: string[] = [];
  const unregisteredContexts: string[] = [];
  const detector = new OfflineDetector();
  const sttSessions: OfflineSttSession[] = [];
  const host: VoiceSessionHost & { emitted: SessionOutboundMessage[] } = {
    emitted,
    emit: (message) => emitted.push(message),
    loadAgent: async (agentId) => createManagedAgent(agentId, `base prompt for ${agentId}`),
    reloadAgentSession: async (agentId, overrides) => {
      reloads.push({ agentId, systemPrompt: overrides.systemPrompt });
      return createManagedAgent(agentId, overrides.systemPrompt);
    },
    rewriteClosedAgentConfig: async () => {},
    sendSpokenInput: async () => {},
    interruptAgentIfRunning: async () => {},
    hasActiveAgentRun: () => false,
  };
  const stt: SpeechToTextProvider = {
    id: "offline",
    createSession: () => {
      const session = new OfflineSttSession();
      sttSessions.push(session);
      return session;
    },
  };
  const voice: VoiceSession = new VoiceSession({
    host,
    logger: pino({ level: "silent" }),
    sessionId: "voice-lane",
    tts: {
      synthesizeSpeech: async () => ({
        stream: Readable.from([Buffer.from("audio")]),
        format: "pcm;rate=24000",
      }),
    },
    stt,
    voice: {
      turnDetection: {
        id: "offline",
        createSession: () => detector,
      } satisfies TurnDetectionProvider,
    },
    voiceBridge: {
      registerVoiceSpeakHandler: (agentId, handler) => registeredSpeak.set(agentId, handler),
      unregisterVoiceSpeakHandler: (agentId) => unregisteredSpeak.push(agentId),
      registerVoiceCallerContext: (agentId, context) => registeredContexts.set(agentId, context),
      unregisterVoiceCallerContext: (agentId) => unregisteredContexts.push(agentId),
    },
    dictation: options?.readiness
      ? {
          stt,
          getSpeechReadiness: options.readiness,
        }
      : undefined,
  });
  return {
    voice,
    host,
    detector,
    sttSessions,
    reloads,
    registeredSpeak,
    registeredContexts,
    unregisteredSpeak,
    unregisteredContexts,
  };
}

function unavailableReadiness(): SpeechReadinessSnapshot {
  const unavailable = {
    enabled: true,
    available: false,
    reasonCode: "model_download_in_progress" as const,
    message: "Voice features are unavailable while models download.",
    retryable: true,
    missingModelIds: ["parakeet-tdt-0.6b-v2-int8" as const],
  };
  return {
    generatedAt: "2026-12-28T10:00:00.000Z",
    requiredLocalModelIds: ["parakeet-tdt-0.6b-v2-int8"],
    missingLocalModelIds: ["parakeet-tdt-0.6b-v2-int8"],
    download: { inProgress: true, error: null },
    realtimeVoice: unavailable,
    dictation: unavailable,
    voiceFeature: unavailable,
  };
}

type AudioOutputMessage = Extract<SessionOutboundMessage, { type: "audio_output" }>;

function messagesOf(
  messages: SessionOutboundMessage[],
  type: SessionOutboundMessage["type"],
): SessionOutboundMessage[] {
  return messages.filter((message) => message.type === type);
}

function audioMessages(messages: SessionOutboundMessage[]): AudioOutputMessage[] {
  return messages.filter(
    (message): message is AudioOutputMessage => message.type === "audio_output",
  );
}

describe("VoiceSession offline lifecycle", () => {
  it("returns readiness metadata instead of starting dictation when speech is unavailable", async () => {
    const harness = createHarness({ readiness: unavailableReadiness });
    await harness.voice.handleDictationStreamStart({
      type: "dictation_stream_start",
      dictationId: "dictation-unavailable",
      format: "audio/pcm;rate=16000;bits=16",
    });

    expect(harness.host.emitted).toEqual([
      {
        type: "dictation_stream_error",
        payload: {
          dictationId: "dictation-unavailable",
          error: "Voice features are unavailable while models download.",
          retryable: true,
          reasonCode: "model_download_in_progress",
          missingModelIds: ["parakeet-tdt-0.6b-v2-int8"],
        },
      },
    ]);
    expect(harness.voice.hasDemand).toBe(false);
  });

  it("rejects malformed voice targets in the response path without loading or mutating an agent", async () => {
    const harness = createHarness();
    await harness.voice.handleSetVoiceMode(true, "not-a-uuid", "request-invalid");

    expect(harness.host.emitted).toEqual([
      {
        type: "set_voice_mode_response",
        payload: {
          requestId: "request-invalid",
          enabled: false,
          agentId: null,
          accepted: false,
          error: "set_voice_mode: agentId must be a UUID",
        },
      },
    ]);
    expect(harness.reloads).toEqual([]);
    expect(harness.registeredSpeak.size).toBe(0);
    expect(harness.voice.hasDemand).toBe(false);
  });

  it("switches voice agents atomically, restores the previous prompt, and updates bridge registrations", async () => {
    const harness = createHarness();
    await harness.voice.handleSetVoiceMode(true, AGENT_ONE, "enable-one");
    expect(harness.voice.isActiveForAgent(AGENT_ONE)).toBe(true);
    expect(harness.voice.isActiveForAgent(AGENT_TWO)).toBe(false);
    expect(harness.registeredSpeak.has(AGENT_ONE)).toBe(true);
    expect(harness.registeredContexts.has(AGENT_ONE)).toBe(true);
    expect(harness.reloads[0].agentId).toBe(AGENT_ONE);
    expect(harness.reloads[0].systemPrompt).toContain("<paseo_voice_mode>");

    await harness.voice.handleSetVoiceMode(true, AGENT_TWO, "switch-two");
    expect(harness.voice.isActiveForAgent(AGENT_ONE)).toBe(false);
    expect(harness.voice.isActiveForAgent(AGENT_TWO)).toBe(true);
    expect(harness.detector.closeCalls).toBe(1);
    expect(harness.sttSessions[0].closeCalls).toBe(1);
    expect(harness.unregisteredSpeak).toEqual([AGENT_ONE]);
    expect(harness.unregisteredContexts).toEqual([AGENT_ONE]);
    expect(harness.registeredSpeak.has(AGENT_TWO)).toBe(true);
    expect(harness.registeredContexts.has(AGENT_TWO)).toBe(true);
    expect(harness.reloads[1].agentId).toBe(AGENT_ONE);
    expect(harness.reloads[1].systemPrompt).toContain("Paseo voice mode is now off.");
    expect(harness.reloads[2].agentId).toBe(AGENT_TWO);
    expect(harness.reloads[2].systemPrompt).toContain("<paseo_voice_mode>");

    await harness.voice.handleSetVoiceMode(false, undefined, "disable-two");
    expect(harness.voice.isActiveForAgent(AGENT_TWO)).toBe(false);
    expect(harness.unregisteredSpeak).toEqual([AGENT_ONE, AGENT_TWO]);
    expect(harness.unregisteredContexts).toEqual([AGENT_ONE, AGENT_TWO]);
    expect(
      harness.host.emitted.filter((message) => message.type === "set_voice_mode_response"),
    ).toEqual([
      {
        type: "set_voice_mode_response",
        payload: {
          requestId: "enable-one",
          enabled: true,
          agentId: AGENT_ONE,
          accepted: true,
          error: null,
        },
      },
      {
        type: "set_voice_mode_response",
        payload: {
          requestId: "switch-two",
          enabled: true,
          agentId: AGENT_TWO,
          accepted: true,
          error: null,
        },
      },
      {
        type: "set_voice_mode_response",
        payload: {
          requestId: "disable-two",
          enabled: false,
          agentId: null,
          accepted: true,
          error: null,
        },
      },
    ]);
    await harness.voice.cleanup();
  });

  it("forwards voice speak through TTS and aborts it when the session is canceled", async () => {
    const harness = createHarness();
    await harness.voice.handleSetVoiceMode(true, AGENT_ONE);
    const speak = harness.registeredSpeak.get(AGENT_ONE);
    if (!speak) throw new Error("voice speak handler was not registered");

    const playback = speak({
      text: "say this",
      callerAgentId: AGENT_ONE,
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(audioMessages(harness.host.emitted)).toHaveLength(1));
    const audio = audioMessages(harness.host.emitted)[0];
    expect(audio.payload.isVoiceMode).toBe(true);
    expect(audio.payload.audio).toBe(Buffer.from("audio").toString("base64"));
    harness.voice.handleAudioPlayed(audio.payload.id);
    await playback;
    expect(messagesOf(harness.host.emitted, "activity_log").at(-1)).toMatchObject({
      type: "activity_log",
      payload: { type: "assistant", content: "say this" },
    });

    const aborting = speak({
      text: "cancel this",
      callerAgentId: AGENT_ONE,
      signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(audioMessages(harness.host.emitted)).toHaveLength(2));
    await harness.voice.handleAbort();
    await aborting;
    await harness.voice.cleanup();
  });
});
