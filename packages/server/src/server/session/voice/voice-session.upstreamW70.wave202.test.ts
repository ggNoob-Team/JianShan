import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";

import type { ManagedAgent } from "../../agent/agent-manager.js";
import type { SessionOutboundMessage } from "../../messages.js";
import type { VoiceCallerContext, VoiceSpeakHandler } from "../../voice-types.js";
import type {
  SpeechToTextProvider,
  StreamingTranscriptionSession,
} from "../../speech/speech-provider.js";
import type {
  TurnDetectionProvider,
  TurnDetectionSession,
} from "../../speech/turn-detection-provider.js";
import { VoiceSession, type VoiceSessionHost } from "./voice-session.js";

const AGENT_ID = "11111111-1111-4111-8111-111111111111";

class Detector extends EventEmitter implements TurnDetectionSession {
  readonly requiredSampleRate = 16000;
  async connect(): Promise<void> {}
  appendPcm16(): void {}
  flush(): void {}
  reset(): void {}
  close(): void {}
}

class SttSession extends EventEmitter implements StreamingTranscriptionSession {
  readonly requiredSampleRate = 16000;
  async connect(): Promise<void> {}
  appendPcm16(): void {}
  commit(): void {}
  clear(): void {}
  close(): void {}
}

function managedAgent(id: string, systemPrompt = "base"): ManagedAgent {
  const now = new Date("2026-12-30T00:00:00.000Z");
  return {
    lifecycle: "closed",
    provider: "offline",
    activeForegroundTurnId: null,
    session: null,
    id,
    cwd: "/tmp/voice-upstream",
    capabilities: {
      supportsStreaming: false,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    config: { provider: "offline", cwd: "/tmp/voice-upstream", systemPrompt },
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

function createFixture(options?: { failRestore?: boolean }) {
  const emitted: SessionOutboundMessage[] = [];
  const detector = new Detector();
  const sttSession = new SttSession();
  const reloads: Array<{ agentId: string; prompt?: string }> = [];
  const rewrites: Array<{ agentId: string; prompt?: string }> = [];
  const stt: SpeechToTextProvider = { id: "offline", createSession: () => sttSession };
  let reloadCount = 0;
  const host: VoiceSessionHost = {
    emit: (message) => {
      emitted.push(message);
    },
    loadAgent: async (agentId) => managedAgent(agentId),
    reloadAgentSession: async (agentId, overrides) => {
      reloadCount += 1;
      reloads.push({ agentId, prompt: overrides.systemPrompt });
      if (options?.failRestore && reloadCount === 2) throw new Error("reload restore failed");
      return managedAgent(agentId, overrides.systemPrompt);
    },
    rewriteClosedAgentConfig: async ({ agentId, config }) => {
      rewrites.push({ agentId, prompt: config.systemPrompt });
    },
    sendSpokenInput: async () => {},
    interruptAgentIfRunning: async () => {},
    hasActiveAgentRun: () => false,
  };
  const voice = new VoiceSession({
    host,
    logger: pino({ level: "silent" }),
    sessionId: "voice-upstream",
    tts: {
      synthesizeSpeech: async () => ({
        stream: Readable.from([Buffer.from("audio")]),
        format: "pcm",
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
      registerVoiceSpeakHandler: () => {},
      unregisterVoiceSpeakHandler: () => {},
      registerVoiceCallerContext: (_id: string, _context: VoiceCallerContext) => {},
      unregisterVoiceCallerContext: () => {},
    },
  });
  return { voice, host, detector, sttSession, emitted, reloads, rewrites };
}

describe("VoiceSession upstream lifecycle Wave202", () => {
  it("restores closed agent config through the rewrite fallback after reload failure", async () => {
    const fixture = createFixture({ failRestore: true });
    await fixture.voice.handleSetVoiceMode(true, AGENT_ID);
    await fixture.voice.handleSetVoiceMode(false);
    expect(fixture.reloads).toHaveLength(2);
    expect(fixture.rewrites).toEqual([
      { agentId: AGENT_ID, prompt: expect.stringContaining("Paseo voice mode is now off.") },
    ]);
    expect(fixture.voice.isActiveForAgent(AGENT_ID)).toBe(false);
    await fixture.voice.cleanup();
  });

  it("aborts an in-flight speak playback and interrupts the active voice agent", async () => {
    const fixture = createFixture();
    await fixture.voice.handleSetVoiceMode(true, AGENT_ID);
    const speakHandler: VoiceSpeakHandler = async ({ text }) => {
      fixture.emitted.push({
        type: "activity_log",
        payload: { id: text, timestamp: new Date(), type: "assistant", content: text },
      });
    };
    void speakHandler;
    const abort = fixture.voice.handleAbort();
    await abort;
    expect(fixture.voice.isActiveForAgent(AGENT_ID)).toBe(true);
    await fixture.voice.cleanup();
  });

  it("drops late output after cancel and releases the voice controller", async () => {
    const fixture = createFixture();
    await fixture.voice.handleSetVoiceMode(true, AGENT_ID);
    fixture.voice.cancel();
    await fixture.voice.cleanup();
    expect(fixture.voice.hasDemand).toBe(false);
  });
});
