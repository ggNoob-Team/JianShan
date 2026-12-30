import { beforeEach, describe, expect, it, vi } from "vitest";

interface Call {
  method: string;
  args: unknown[];
}

const nativeAdapter = vi.hoisted(() => {
  const calls: Call[] = [];
  const record = (method: string, args: unknown[] = []) => {
    calls.push({ method, args });
  };

  return {
    calls,
    initialize: async () => {
      record("initialize");
      return "initialized";
    },
    playPCMData: (audioData: Uint8Array) => {
      record("playPCMData", [audioData]);
      return "queued";
    },
    bypassVoiceProcessing: (bypass: boolean) => {
      record("bypassVoiceProcessing", [bypass]);
      return "bypass-updated";
    },
    toggleRecording: (value: boolean) => {
      record("toggleRecording", [value]);
      return value;
    },
    startDictation: undefined as (() => boolean) | undefined,
    isRecording: () => {
      record("isRecording");
      return true;
    },
    releaseAudioSession: undefined as (() => unknown) | undefined,
    tearDown: () => {
      record("tearDown");
      return "torn-down";
    },
    restart: () => {
      record("restart");
      return "restarted";
    },
    getMicrophonePermissionsAsync: async () => {
      record("getMicrophonePermissionsAsync");
      return { status: "granted" };
    },
    requestMicrophonePermissionsAsync: async () => {
      record("requestMicrophonePermissionsAsync");
      return { status: "granted" };
    },
    getMicrophoneModeIOS: () => {
      record("getMicrophoneModeIOS");
      return "voiceChat";
    },
    setMicrophoneModeIOS: () => {
      record("setMicrophoneModeIOS");
      return "mode-set";
    },
    isPlaying: () => {
      record("isPlaying");
      return false;
    },
    stopPlayback: () => {
      record("stopPlayback");
      return "stopped";
    },
    pausePlayback: () => {
      record("pausePlayback");
      return "paused";
    },
    resumePlayback: () => {
      record("resumePlayback");
      return "resumed";
    },
    addListener: (eventName: string, handler: (event: unknown) => void) => {
      record("addListener", [eventName, handler]);
      return {
        remove: () => record("remove"),
      };
    },
  };
});

vi.mock("../src/ExpoTwoWayAudioModule", () => ({ default: nativeAdapter }));

import {
  bypassVoiceProcessing,
  getMicrophoneModeIOS,
  getMicrophonePermissionsAsync,
  initialize,
  isPlaying,
  isRecording,
  pausePlayback,
  playPCMData,
  releaseAudioSession,
  requestMicrophonePermissionsAsync,
  restart,
  resumePlayback,
  setMicrophoneModeIOS,
  startDictation,
  stopPlayback,
  tearDown,
  toggleRecording,
} from "../src/core";
import { addExpoTwoWayAudioEventListener } from "../src/events";

beforeEach(() => {
  nativeAdapter.calls.length = 0;
  nativeAdapter.startDictation = undefined;
  nativeAdapter.releaseAudioSession = undefined;
});

describe("two-way audio JS core", () => {
  it("delegates the public audio operations to the native boundary unchanged", async () => {
    nativeAdapter.startDictation = () => {
      nativeAdapter.calls.push({ method: "startDictation", args: [] });
      return false;
    };
    nativeAdapter.releaseAudioSession = () => {
      nativeAdapter.calls.push({ method: "releaseAudioSession", args: [] });
      return "released";
    };
    const pcm = Uint8Array.from([4, 8, 15]);

    await expect(initialize()).resolves.toBe("initialized");
    expect(playPCMData(pcm)).toBe("queued");
    expect(bypassVoiceProcessing(true)).toBe("bypass-updated");
    expect(toggleRecording(false)).toBe(false);
    expect(startDictation()).toBe(false);
    expect(isRecording()).toBe(true);
    expect(releaseAudioSession()).toBe("released");
    expect(tearDown()).toBe("torn-down");
    expect(restart()).toBe("restarted");
    await expect(getMicrophonePermissionsAsync()).resolves.toEqual({ status: "granted" });
    await expect(requestMicrophonePermissionsAsync()).resolves.toEqual({ status: "granted" });
    expect(getMicrophoneModeIOS()).toBe("voiceChat");
    expect(setMicrophoneModeIOS()).toBe("mode-set");
    expect(isPlaying()).toBe(false);
    expect(stopPlayback()).toBe("stopped");
    expect(pausePlayback()).toBe("paused");
    expect(resumePlayback()).toBe("resumed");

    expect(nativeAdapter.calls).toEqual([
      { method: "initialize", args: [] },
      { method: "playPCMData", args: [pcm] },
      { method: "bypassVoiceProcessing", args: [true] },
      { method: "toggleRecording", args: [false] },
      { method: "startDictation", args: [] },
      { method: "isRecording", args: [] },
      { method: "releaseAudioSession", args: [] },
      { method: "tearDown", args: [] },
      { method: "restart", args: [] },
      { method: "getMicrophonePermissionsAsync", args: [] },
      { method: "requestMicrophonePermissionsAsync", args: [] },
      { method: "getMicrophoneModeIOS", args: [] },
      { method: "setMicrophoneModeIOS", args: [] },
      { method: "isPlaying", args: [] },
      { method: "stopPlayback", args: [] },
      { method: "pausePlayback", args: [] },
      { method: "resumePlayback", args: [] },
    ]);
  });

  it("falls back to legacy recording and makes optional release safe", () => {
    expect(startDictation()).toBe(true);
    expect(releaseAudioSession()).toBeUndefined();
    expect(nativeAdapter.calls).toEqual([{ method: "toggleRecording", args: [true] }]);
  });

  it("forwards event subscriptions and preserves the native unsubscribe handle", () => {
    const handler = () => undefined;
    const subscription = addExpoTwoWayAudioEventListener("onRecordingChange", handler);

    expect(nativeAdapter.calls[0].method).toBe("addListener");
    expect(nativeAdapter.calls[0].args[0]).toBe("onRecordingChange");
    expect(nativeAdapter.calls[0].args[1]).toBe(handler);

    subscription.remove();
    expect(nativeAdapter.calls).toEqual([
      { method: "addListener", args: ["onRecordingChange", handler] },
      { method: "remove", args: [] },
    ]);
  });
});
