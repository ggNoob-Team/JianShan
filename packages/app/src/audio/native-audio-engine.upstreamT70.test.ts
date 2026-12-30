import { describe, expect, it, vi } from "vitest";
import type { AudioEngineCallbacks } from "./audio-engine-types";
import { createNativeAudioEngine, type TwoWayAudioModule } from "./native-audio-engine";

function nativeFixture() {
  let microphoneListener: ((event: { data: Uint8Array }) => void) | undefined;
  let volumeListener: ((event: { data: number }) => void) | undefined;
  let interruptionListener: ((event: { data: string }) => void) | undefined;
  type ListenerRegistration =
    | ["onMicrophoneData", (event: { data: Uint8Array }) => void]
    | ["onInputVolumeLevelData", (event: { data: number }) => void]
    | ["onAudioInterruption", (event: { data: string }) => void];
  const addExpoTwoWayAudioEventListener = (...args: ListenerRegistration): { remove(): void } => {
    const [event, listener] = args;
    if (event === "onMicrophoneData") microphoneListener = listener;
    if (event === "onInputVolumeLevelData") volumeListener = listener;
    if (event === "onAudioInterruption") interruptionListener = listener;
    return { remove: vi.fn(() => undefined) };
  };

  const native: TwoWayAudioModule & { resumePlayback(): void; stopPlayback(): void } = {
    initialize: vi.fn(async () => true),
    tearDown: vi.fn(),
    toggleRecording: vi.fn(() => true),
    startDictation: vi.fn(() => true),
    releaseAudioSession: vi.fn(),
    playPCMData: vi.fn(),
    resumePlayback: vi.fn(),
    stopPlayback: vi.fn(),
    getMicrophonePermissionsAsync: vi.fn(async () => ({ granted: true })),
    requestMicrophonePermissionsAsync: vi.fn(async () => ({ granted: true })),
    addExpoTwoWayAudioEventListener,
  };
  return {
    native,
    emit(event: string, data: Uint8Array | number | string) {
      if (event === "onMicrophoneData" && data instanceof Uint8Array) {
        microphoneListener?.({ data });
      } else if (event === "onInputVolumeLevelData" && typeof data === "number") {
        volumeListener?.({ data });
      } else if (event === "onAudioInterruption" && typeof data === "string") {
        interruptionListener?.({ data });
      }
    },
  };
}

function callbacks() {
  return {
    onCaptureData: vi.fn(),
    onVolumeLevel: vi.fn(),
    onInterruption: vi.fn(),
    onCaptureAvailabilityChange: vi.fn(),
  } satisfies AudioEngineCallbacks;
}

describe("native audio engine upstream contract", () => {
  it("selects dictation mode, forwards capture events, mutes, and handles pause/resume", async () => {
    const fixture = nativeFixture();
    const cb = callbacks();
    const engine = createNativeAudioEngine(
      { native: fixture.native, playEncodedAudio: vi.fn(async () => 1) },
      cb,
      { captureMode: "dictation" },
    );
    await engine.startCapture();
    expect(fixture.native.startDictation).toHaveBeenCalledOnce();
    fixture.emit("onMicrophoneData", new Uint8Array([1, 2]));
    fixture.emit("onInputVolumeLevelData", 0.7);
    expect(cb.onCaptureData).toHaveBeenCalledWith(new Uint8Array([1, 2]));
    expect(cb.onVolumeLevel).toHaveBeenCalledWith(0.7);
    fixture.emit("onAudioInterruption", "capture_paused");
    fixture.emit("onAudioInterruption", "capture_resumed");
    expect(cb.onCaptureAvailabilityChange).toHaveBeenNthCalledWith(1, false);
    expect(cb.onCaptureAvailabilityChange).toHaveBeenNthCalledWith(2, true);
    expect(engine.toggleMute()).toBe(true);
    fixture.emit("onMicrophoneData", new Uint8Array([3]));
    fixture.emit("onInputVolumeLevelData", 0.9);
    expect(cb.onCaptureData).toHaveBeenCalledOnce();
    expect(cb.onVolumeLevel).toHaveBeenLastCalledWith(0);
    await engine.stopCapture();
    expect(fixture.native.toggleRecording).toHaveBeenCalledWith(false);
    expect(cb.onCaptureAvailabilityChange).toHaveBeenLastCalledWith(true);
  });

  it("turns a blocked interruption into an interruption callback and recovers for a later capture", async () => {
    const fixture = nativeFixture();
    const cb = callbacks();
    const engine = createNativeAudioEngine(
      { native: fixture.native, playEncodedAudio: vi.fn(async () => 1) },
      cb,
    );
    await engine.startCapture();
    fixture.emit("onInputVolumeLevelData", 0.8);
    fixture.emit("onAudioInterruption", "blocked");
    expect(cb.onInterruption).toHaveBeenCalledOnce();
    expect(cb.onVolumeLevel).toHaveBeenLastCalledWith(0);
    await engine.startCapture();
    expect(fixture.native.toggleRecording).toHaveBeenLastCalledWith(true);
    await engine.destroy();
    expect(fixture.native.releaseAudioSession).toHaveBeenCalled();
    expect(() => fixture.emit("onMicrophoneData", new Uint8Array([8]))).not.toThrow();
  });

  it("fails permission and failed native starts without leaving capture active", async () => {
    const fixture = nativeFixture();
    fixture.native.getMicrophonePermissionsAsync = vi.fn(async () => ({ granted: false }));
    fixture.native.requestMicrophonePermissionsAsync = vi.fn(async () => ({ granted: false }));
    const denied = createNativeAudioEngine(
      { native: fixture.native, playEncodedAudio: vi.fn(async () => 1) },
      callbacks(),
    );
    await expect(denied.startCapture()).rejects.toMatchObject({
      name: "AudioCaptureStartError",
      reason: "permissionDenied",
    });

    const failedFixture = nativeFixture();
    failedFixture.native.toggleRecording = vi.fn(() => false);
    const failed = createNativeAudioEngine(
      { native: failedFixture.native, playEncodedAudio: vi.fn(async () => 1) },
      callbacks(),
    );
    await expect(failed.startCapture()).rejects.toThrow("Microphone capture could not start.");
    await failed.destroy();
    expect(failedFixture.native.releaseAudioSession).toHaveBeenCalled();
  });
});
