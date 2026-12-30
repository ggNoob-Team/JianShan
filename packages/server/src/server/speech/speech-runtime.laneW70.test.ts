import pino from "pino";
import { describe, expect, it } from "vitest";

import type { PaseoSpeechConfig } from "../bootstrap.js";
import { createSpeechService } from "./speech-runtime.js";

function createProviders(enabled: boolean): NonNullable<PaseoSpeechConfig["providers"]> {
  return {
    dictationStt: { provider: "local", explicit: true, enabled },
    voiceTurnDetection: { provider: "local", explicit: true, enabled },
    voiceStt: { provider: "local", explicit: true, enabled },
    voiceTts: { provider: "local", explicit: true, enabled },
  };
}

describe("speech runtime offline lifecycle", () => {
  it("keeps every feature disabled, exposes configured languages, and makes start/stop idempotent", async () => {
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: {
        localModelsDir: "/tmp/lane-speech-models",
        providers: createProviders(false),
        sttLanguages: { voice: "fr", dictation: "de" },
      },
    });
    const snapshots: ReturnType<typeof runtime.getReadiness>[] = [];
    const unsubscribe = runtime.onReadinessChange((snapshot) => snapshots.push(snapshot));

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      requiredLocalModelIds: [],
      missingLocalModelIds: [],
      download: { inProgress: false, error: null },
      realtimeVoice: {
        enabled: false,
        available: false,
        reasonCode: "disabled",
        retryable: false,
        missingModelIds: [],
        message: "Voice mode is off. Turn it on in Settings > Voice.",
      },
      dictation: {
        enabled: false,
        available: false,
        reasonCode: "disabled",
        retryable: false,
        missingModelIds: [],
        message: "Dictation is off. Turn it on in Settings > Voice.",
      },
      voiceFeature: {
        enabled: false,
        available: false,
        reasonCode: "disabled",
        retryable: false,
        missingModelIds: [],
        message: "Voice features are disabled in daemon config.",
      },
    });
    expect(runtime.resolveStt()).toBeNull();
    expect(runtime.resolveTts()).toBeNull();
    expect(runtime.resolveTurnDetection()).toBeNull();
    expect(runtime.resolveDictationStt()).toBeNull();
    expect(runtime.resolveSttLanguage()).toBe("fr");
    expect(runtime.resolveDictationSttLanguage()).toBe("de");

    runtime.start();
    runtime.start();
    await runtime.ready;
    expect(runtime.getReadiness()).toMatchObject({
      realtimeVoice: { reasonCode: "disabled" },
      dictation: { reasonCode: "disabled" },
      voiceFeature: { reasonCode: "disabled" },
    });
    expect(snapshots).toHaveLength(1);

    unsubscribe();
    await runtime.stop();
    await runtime.stop();
    expect(runtime.getReadiness().download.inProgress).toBe(false);
  });

  it("reports precise unavailable states when local providers are enabled without local configuration", async () => {
    const runtime = createSpeechService({
      logger: pino({ level: "silent" }),
      speechConfig: {
        localModelsDir: "/tmp/lane-speech-models",
        providers: createProviders(true),
        sttLanguages: { voice: "en", dictation: "en" },
      },
    });
    const snapshots: ReturnType<typeof runtime.getReadiness>[] = [];
    runtime.onReadinessChange((snapshot) => snapshots.push(snapshot));
    runtime.start();
    await runtime.ready;

    const readiness = runtime.getReadiness();
    expect(readiness.requiredLocalModelIds).toEqual([]);
    expect(readiness.missingLocalModelIds).toEqual([]);
    expect(readiness.download).toEqual({ inProgress: false, error: null });
    expect(readiness.realtimeVoice).toMatchObject({
      enabled: true,
      available: false,
      reasonCode: "turn_detection_unavailable",
      retryable: false,
      missingModelIds: [],
      message: "Realtime voice is unavailable: turn-detection service is not ready.",
    });
    expect(readiness.dictation).toMatchObject({
      enabled: true,
      available: false,
      reasonCode: "stt_unavailable",
      retryable: false,
      missingModelIds: [],
      message: "Dictation is unavailable: speech-to-text service is not ready.",
    });
    expect(readiness.voiceFeature).toMatchObject({
      enabled: true,
      available: true,
      reasonCode: "ready",
      retryable: false,
      missingModelIds: [],
      message: "Voice features are ready.",
    });
    expect(snapshots).toHaveLength(1);
    expect(snapshots.at(-1)?.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    await runtime.stop();
  });
});
