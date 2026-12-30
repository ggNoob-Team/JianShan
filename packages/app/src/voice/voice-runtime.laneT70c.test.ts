import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonServerInfo } from "@/stores/session-store";
import type { AudioEngine } from "@/audio";
import { createVoiceRuntime, type VoiceSessionAdapter } from "./voice-runtime";
import { loadThinkingCue } from "./thinking-cue";

function createEngine(overrides: Partial<AudioEngine> = {}): AudioEngine {
  return {
    initialize: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    startCapture: vi.fn().mockResolvedValue(undefined),
    stopCapture: vi.fn().mockResolvedValue(undefined),
    toggleMute: vi.fn().mockReturnValue(true),
    isMuted: vi.fn().mockReturnValue(false),
    play: vi.fn().mockResolvedValue(0.1),
    stop: vi.fn(),
    clearQueue: vi.fn(),
    isPlaying: vi.fn().mockReturnValue(false),
    ...overrides,
  };
}

function createAdapter(serverId: string): VoiceSessionAdapter {
  return {
    serverId,
    setVoiceMode: vi.fn().mockResolvedValue(undefined),
    sendVoiceAudioChunk: vi.fn().mockResolvedValue(undefined),
    audioPlayed: vi.fn().mockResolvedValue(undefined),
    abortRequest: vi.fn().mockResolvedValue(undefined),
    setAssistantAudioPlaying: vi.fn(),
  };
}

function serverInfo(serverId: string, enabled = true): DaemonServerInfo {
  return {
    serverId,
    hostname: `${serverId}.local`,
    version: "1.0.0",
    capabilities: {
      voice: {
        voice: { enabled, reason: enabled ? "" : "voice disabled by host" },
        dictation: { enabled, reason: enabled ? "" : "dictation disabled by host" },
      },
    },
  };
}

function createRuntime(
  engine: AudioEngine = createEngine(),
  info: (serverId: string) => DaemonServerInfo | null = (serverId) => serverInfo(serverId),
) {
  const activateKeepAwake = vi.fn().mockResolvedValue(undefined);
  const deactivateKeepAwake = vi.fn().mockResolvedValue(undefined);
  const runtime = createVoiceRuntime({
    engine,
    getServerInfo: info,
    activateKeepAwake,
    deactivateKeepAwake,
    loadThinkingCue,
  });
  return { runtime, activateKeepAwake, deactivateKeepAwake };
}

function audioPayload(id: string, groupId: string, chunkIndex: number, isLastChunk: boolean) {
  return {
    id,
    groupId,
    chunkIndex,
    isLastChunk,
    isVoiceMode: true,
    format: "mp3",
    audio: Buffer.from(`audio-${chunkIndex}`).toString("base64"),
  } as const;
}

describe("voice runtime lane T behavior", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("rejects missing, disconnected, and capability-disabled sessions without allocating audio", async () => {
    const engine = createEngine();
    const missing = createRuntime(engine).runtime;
    await expect(missing.startVoice("missing", "agent-1")).rejects.toThrow(
      "Voice runtime is not ready for host missing",
    );
    expect(engine.initialize).not.toHaveBeenCalled();

    const disconnectedAdapter = createAdapter("offline");
    const disconnected = createRuntime().runtime;
    const unregister = disconnected.registerSession(disconnectedAdapter);
    disconnected.updateSessionConnection("offline", false);
    await expect(disconnected.startVoice("offline", "agent-1")).rejects.toThrow(
      "Host offline is not connected",
    );
    unregister();

    const unavailable = createRuntime(createEngine(), (serverId) =>
      serverInfo(serverId, false),
    ).runtime;
    unavailable.registerSession(createAdapter("disabled"));
    await expect(unavailable.startVoice("disabled", "agent-1")).rejects.toThrow(
      "voice disabled by host",
    );
  });

  it("rolls back every resource when capture fails after voice mode is enabled", async () => {
    const captureError = new Error("microphone denied");
    const engine = createEngine({ startCapture: vi.fn().mockRejectedValue(captureError) });
    const { runtime, activateKeepAwake, deactivateKeepAwake } = createRuntime(engine);
    const adapter = createAdapter("server-a");
    runtime.registerSession(adapter);

    await expect(runtime.startVoice("server-a", "agent-a")).rejects.toBe(captureError);
    expect(activateKeepAwake).toHaveBeenCalledWith("paseo:voice");
    expect(adapter.setVoiceMode).toHaveBeenNthCalledWith(1, true, "agent-a");
    expect(adapter.setVoiceMode).toHaveBeenNthCalledWith(2, false);
    expect(engine.stop).toHaveBeenCalledOnce();
    expect(engine.clearQueue).toHaveBeenCalledOnce();
    expect(engine.stopCapture).toHaveBeenCalledOnce();
    expect(deactivateKeepAwake).toHaveBeenCalledWith("paseo:voice");
    expect(runtime.getSnapshot()).toEqual({
      phase: "disabled",
      isVoiceMode: false,
      isVoiceSwitching: false,
      isMuted: false,
      activeServerId: null,
      activeAgentId: null,
    });
  });

  it("switches agents by disabling the previous adapter before starting the new one", async () => {
    const first = createAdapter("server-a");
    const second = createAdapter("server-b");
    const engine = createEngine();
    const { runtime } = createRuntime(engine);
    runtime.registerSession(first);
    runtime.registerSession(second);

    await runtime.startVoice("server-a", "agent-a");
    await runtime.startVoice("server-b", "agent-b");

    expect(first.setVoiceMode).toHaveBeenNthCalledWith(2, false);
    expect(first.setAssistantAudioPlaying).toHaveBeenCalledWith(false);
    expect(second.setVoiceMode).toHaveBeenCalledWith(true, "agent-b");
    expect(runtime.getSnapshot()).toMatchObject({
      phase: "listening",
      isVoiceMode: true,
      activeServerId: "server-b",
      activeAgentId: "agent-b",
    });
  });

  it("streams only non-empty capture data, resets the stream while muted, and releases on stop", async () => {
    const engine = createEngine();
    const adapter = createAdapter("server-a");
    const { runtime, deactivateKeepAwake } = createRuntime(engine);
    runtime.registerSession(adapter);
    await runtime.startVoice("server-a", "agent-a");

    runtime.handleCapturePcm(new Uint8Array());
    expect(adapter.sendVoiceAudioChunk).not.toHaveBeenCalled();
    runtime.handleCapturePcm(new Uint8Array([0, 1, 2, 255]));
    expect(adapter.sendVoiceAudioChunk).toHaveBeenCalledWith(
      "AAEC/w==",
      "audio/pcm;rate=16000;bits=16",
    );

    vi.mocked(engine.toggleMute).mockReturnValueOnce(true);
    runtime.toggleMute();
    expect(runtime.getSnapshot().isMuted).toBe(true);
    runtime.handleCapturePcm(new Uint8Array([3]));
    expect(adapter.sendVoiceAudioChunk).toHaveBeenCalledTimes(1);

    vi.mocked(engine.toggleMute).mockReturnValueOnce(false);
    runtime.toggleMute();
    expect(runtime.getSnapshot().isMuted).toBe(false);
    await runtime.stopVoice();
    expect(engine.stop).toHaveBeenCalledOnce();
    expect(engine.clearQueue).toHaveBeenCalledOnce();
    expect(adapter.setVoiceMode).toHaveBeenLastCalledWith(false);
    expect(deactivateKeepAwake).toHaveBeenCalledWith("paseo:voice");
    expect(runtime.getSnapshot().phase).toBe("disabled");
  });

  it("publishes smoothed telemetry and clears speaking duration when server speech ends", async () => {
    const engine = createEngine();
    const { runtime } = createRuntime(engine);
    runtime.registerSession(createAdapter("server-a"));
    await runtime.startVoice("server-a", "agent-a");
    const telemetryUpdates: number[] = [];
    const unsubscribe = runtime.subscribeTelemetry(() => {
      telemetryUpdates.push(runtime.getTelemetrySnapshot().volume);
    });

    runtime.handleCaptureVolume(1);
    expect(runtime.getTelemetrySnapshot().volume).toBe(0.35);
    runtime.handleCaptureVolume(0);
    expect(runtime.getTelemetrySnapshot().volume).toBe(0.287);
    runtime.onServerSpeechStateChanged("server-a", true);
    await vi.advanceTimersByTimeAsync(250);
    expect(runtime.getTelemetrySnapshot().segmentDuration).toBeGreaterThan(0);
    runtime.onServerSpeechStateChanged("server-a", false);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(false);
    expect(runtime.getTelemetrySnapshot().segmentDuration).toBe(0);
    expect(telemetryUpdates.length).toBeGreaterThan(2);
    unsubscribe();
  });

  it("plays and acknowledges ordered audio chunks, while ignoring inactive output", async () => {
    const engine = createEngine();
    const adapter = createAdapter("server-a");
    const { runtime } = createRuntime(engine);
    runtime.registerSession(adapter);
    await runtime.startVoice("server-a", "agent-a");

    runtime.handleAudioOutput("other-server", audioPayload("ignored", "group-ignored", 0, true));
    expect(engine.play).not.toHaveBeenCalled();

    runtime.handleAudioOutput("server-a", audioPayload("chunk-0", "group-a", 0, false));
    runtime.handleAudioOutput("server-a", audioPayload("chunk-1", "group-a", 1, true));
    await vi.waitFor(() => {
      expect(engine.play).toHaveBeenCalledTimes(2);
      expect(adapter.audioPlayed).toHaveBeenNthCalledWith(1, "chunk-0");
      expect(adapter.audioPlayed).toHaveBeenNthCalledWith(2, "chunk-1");
    });
    const [source] = vi.mocked(engine.play).mock.calls[0]!;
    expect(source.type).toBe("audio/mpeg");
    expect(source.size).toBe(Buffer.from("audio-0").byteLength);
    expect(runtime.getSnapshot().phase).toBe("listening");
  });

  it("stops cue playback and session listeners when destroyed", async () => {
    const engine = createEngine();
    const adapter = createAdapter("server-a");
    const { runtime } = createRuntime(engine);
    const listener = vi.fn();
    runtime.subscribe(listener);
    runtime.registerSession(adapter);
    await runtime.startVoice("server-a", "agent-a");
    listener.mockClear();

    await runtime.destroy();
    expect(engine.stopCapture).toHaveBeenCalledOnce();
    expect(engine.destroy).toHaveBeenCalledOnce();
    expect(runtime.getSnapshot()).toEqual({
      phase: "disabled",
      isVoiceMode: false,
      isVoiceSwitching: false,
      isMuted: false,
      activeServerId: null,
      activeAgentId: null,
    });
    expect(listener).toHaveBeenCalledTimes(2);
    expect(runtime.isVoiceModeForAgent("server-a", "agent-a")).toBe(false);
  });
});
