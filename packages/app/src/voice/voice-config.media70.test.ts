import { describe, expect, it } from "vitest";
import { REALTIME_VOICE_VAD_CONFIG } from "./realtime-voice-config";

describe("voice media configuration", () => {
  it("keeps speech detection thresholds and grace periods explicit", () => {
    expect(REALTIME_VOICE_VAD_CONFIG).toEqual({
      volumeThreshold: 0.12,
      confirmedDropGracePeriodMs: 1000,
      silenceDurationMs: 2000,
      speechConfirmationMs: 120,
      detectionGracePeriodMs: 700,
      interruptGracePeriodMs: 1000,
    });
    expect(REALTIME_VOICE_VAD_CONFIG.speechConfirmationMs).toBeLessThan(
      REALTIME_VOICE_VAD_CONFIG.silenceDurationMs,
    );
  });
});
