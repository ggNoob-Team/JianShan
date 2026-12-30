/** @vitest-environment jsdom */
import { Blob as NodeBlob } from "node:buffer";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const audioFixture = vi.hoisted(() => {
  interface FileRecord {
    exists: boolean;
    base64: string;
    delete: () => void;
  }

  class FixtureRecorder {
    readonly options: unknown;
    isRecording = false;
    uri: string | null = null;
    metering: number | null = null;
    prepareCalls = 0;
    recordCalls = 0;
    stopCalls = 0;
    failPrepare: Error | null = null;
    failStop: Error | null = null;

    constructor(options: unknown) {
      this.options = options;
    }

    async prepareToRecordAsync(): Promise<void> {
      this.prepareCalls += 1;
      if (this.failPrepare) {
        const error = this.failPrepare;
        this.failPrepare = null;
        throw error;
      }
    }

    record(): void {
      this.recordCalls += 1;
      this.isRecording = true;
    }

    async stop(): Promise<void> {
      this.stopCalls += 1;
      if (this.failStop) {
        const error = this.failStop;
        this.failStop = null;
        throw error;
      }
      this.isRecording = false;
    }
  }

  class FixtureFile {
    readonly uri: string;
    private readonly record: FileRecord;

    constructor(uri: string) {
      this.uri = uri;
      this.record = files.get(uri) ?? createRecord();
      files.set(uri, this.record);
      fileInstances.push(this);
    }

    get exists(): boolean {
      return this.record.exists;
    }

    base64(): Promise<string> {
      return Promise.resolve(this.record.base64);
    }

    delete(): void {
      this.record.delete();
      this.record.exists = false;
    }

    info(): { creationTime: number; size: number; uri: string } {
      return {
        creationTime: Date.now(),
        size: this.record.base64.length,
        uri: this.uri,
      };
    }
  }

  class FixtureDirectory {
    readonly exists: boolean;
    private readonly entries: FixtureFile[];

    constructor(..._segments: unknown[]) {
      this.exists = directoryState.exists;
      this.entries = directoryState.entries;
    }

    list(): FixtureFile[] {
      return this.entries;
    }
  }

  const files = new Map<string, FileRecord>();
  const fileInstances: FixtureFile[] = [];
  const directoryState = {
    exists: false,
    entries: [] as FixtureFile[],
  };
  const state = {
    recorder: null as FixtureRecorder | null,
    recordingOptions: null as unknown,
  };
  const permissions = vi.fn(async () => ({ granted: true }));
  const setAudioMode = vi.fn(
    async (_mode: { playsInSilentMode: boolean; allowsRecording: boolean }) => undefined,
  );
  const useAudioRecorder = vi.fn((options: unknown) => {
    if (!state.recorder) {
      state.recorder = new FixtureRecorder(options);
      state.recordingOptions = options;
    }
    return state.recorder;
  });
  const useAudioRecorderState = vi.fn((recorder: FixtureRecorder) => ({
    get isRecording(): boolean {
      return recorder.isRecording;
    },
    get metering(): number | null {
      return recorder.metering;
    },
  }));
  const createRecord = (base64 = "") => ({
    exists: true,
    base64,
    delete: vi.fn(),
  });

  return {
    FixtureDirectory,
    FixtureFile,
    RecordingPresets: { HIGH_QUALITY: {} },
    Paths: { cache: "cache://" },
    fileInstances,
    files,
    directoryState,
    permissions,
    setAudioMode,
    state,
    useAudioRecorder,
    useAudioRecorderState,
    createRecord,
  };
});

vi.mock("expo-audio", () => ({
  RecordingPresets: audioFixture.RecordingPresets,
  requestRecordingPermissionsAsync: audioFixture.permissions,
  setAudioModeAsync: audioFixture.setAudioMode,
  useAudioRecorder: audioFixture.useAudioRecorder,
  useAudioRecorderState: audioFixture.useAudioRecorderState,
}));

vi.mock("expo-file-system", () => ({
  Directory: audioFixture.FixtureDirectory,
  File: audioFixture.FixtureFile,
  Paths: audioFixture.Paths,
}));

import { useAudioRecorder } from "./use-audio-recorder.native";

function getRecorder() {
  const recorder = audioFixture.state.recorder;
  if (!recorder) {
    throw new Error("Expected the native recorder fixture");
  }
  return recorder;
}

function resetFixtures(): void {
  vi.stubGlobal("Blob", NodeBlob);
  audioFixture.permissions.mockReset();
  audioFixture.permissions.mockResolvedValue({ granted: true });
  audioFixture.setAudioMode.mockReset();
  audioFixture.setAudioMode.mockResolvedValue(undefined);
  audioFixture.useAudioRecorder.mockClear();
  audioFixture.useAudioRecorderState.mockClear();
  audioFixture.files.clear();
  audioFixture.fileInstances.length = 0;
  audioFixture.directoryState.exists = false;
  audioFixture.directoryState.entries = [];
  audioFixture.state.recorder = null;
  audioFixture.state.recordingOptions = null;
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetFixtures();
});

describe("useAudioRecorder native lifecycle lane AC70i", () => {
  beforeEach(resetFixtures);

  it("requests permission, configures native recording, and exposes the m4a contract", async () => {
    const onAudioLevel = vi.fn();
    const { result, unmount } = renderHook(() =>
      useAudioRecorder({
        sampleRate: 22_050,
        numberOfChannels: 2,
        bitRate: 96_000,
        onAudioLevel,
      }),
    );

    await act(async () => {
      await result.current.start();
    });

    const recorder = getRecorder();
    expect(audioFixture.permissions).toHaveBeenCalledTimes(1);
    expect(audioFixture.setAudioMode).toHaveBeenCalledWith({
      playsInSilentMode: true,
      allowsRecording: true,
    });
    expect(audioFixture.state.recordingOptions).toEqual({
      sampleRate: 22_050,
      numberOfChannels: 2,
      bitRate: 96_000,
      extension: ".m4a",
      isMeteringEnabled: true,
      android: {
        extension: ".m4a",
        outputFormat: "mpeg4",
        audioEncoder: "aac",
        sampleRate: 22_050,
        audioSource: "voice_communication",
      },
      ios: {
        extension: ".m4a",
        audioQuality: 127,
        sampleRate: 22_050,
        linearPCMBitDepth: 16,
        linearPCMIsBigEndian: false,
        linearPCMIsFloat: false,
      },
      web: {
        mimeType: "audio/webm;codecs=opus",
        bitsPerSecond: 96_000,
      },
    });
    expect(recorder.prepareCalls).toBe(1);
    expect(recorder.recordCalls).toBe(1);
    expect(result.current.isRecording()).toBe(true);
    expect(result.current.getSupportedMimeType()).toBe("audio/m4a");

    await act(async () => {
      await result.current.stop();
    });
    expect(result.current.isRecording()).toBe(false);
    unmount();
  });

  it("keeps the recorder idle after denied permission and retries after permission is granted", async () => {
    audioFixture.permissions.mockResolvedValueOnce({ granted: false });
    const { result, unmount } = renderHook(() => useAudioRecorder());

    await expect(
      act(async () => {
        await result.current.start();
      }),
    ).rejects.toThrow(
      "Failed to start audio recording: Microphone permission denied. Please enable microphone access in your device settings.",
    );
    expect(audioFixture.setAudioMode).not.toHaveBeenCalled();
    expect(audioFixture.useAudioRecorder).toHaveBeenCalledTimes(1);
    expect(result.current.isRecording()).toBe(false);

    await act(async () => {
      await result.current.start();
    });
    const recorder = getRecorder();
    expect(audioFixture.permissions).toHaveBeenCalledTimes(2);
    expect(audioFixture.setAudioMode).toHaveBeenCalledTimes(1);
    expect(recorder.prepareCalls).toBe(1);
    expect(recorder.recordCalls).toBe(1);
    expect(result.current.isRecording()).toBe(true);

    await act(async () => {
      await result.current.stop();
    });
    expect(result.current.isRecording()).toBe(false);
    unmount();
  });

  it("retries a failed prepare operation without leaving a recording active", async () => {
    const { result, unmount } = renderHook(() => useAudioRecorder());
    const recorder = getRecorder();
    recorder.failPrepare = new Error("native encoder unavailable");

    await expect(
      act(async () => {
        await result.current.start();
      }),
    ).rejects.toThrow("Failed to start audio recording: native encoder unavailable");
    expect(recorder.prepareCalls).toBe(1);
    expect(recorder.recordCalls).toBe(0);
    expect(result.current.isRecording()).toBe(false);

    await act(async () => {
      await result.current.start();
    });
    expect(recorder.prepareCalls).toBe(2);
    expect(recorder.recordCalls).toBe(1);
    expect(result.current.isRecording()).toBe(true);

    await act(async () => {
      await result.current.stop();
    });
    expect(recorder.stopCalls).toBe(1);
    expect(result.current.isRecording()).toBe(false);
    unmount();
  });

  it("retries a native stop error and converts the recovered URI to a blob before deleting it", async () => {
    const { result, unmount } = renderHook(() => useAudioRecorder());
    const recorder = getRecorder();
    const recordingUri = "file:///cache/recording.m4a";
    recorder.uri = recordingUri;
    const payload = Uint8Array.from([1, 2, 3, 254]);
    const base64 = btoa(String.fromCharCode(...payload));
    const record = audioFixture.createRecord(base64);
    audioFixture.files.set(recordingUri, record);

    await act(async () => {
      await result.current.start();
    });
    recorder.failStop = new Error("native stop interrupted");

    await expect(
      act(async () => {
        await result.current.stop();
      }),
    ).rejects.toThrow("Failed to stop audio recording: native stop interrupted");
    expect(recorder.stopCalls).toBe(1);
    expect(result.current.isRecording()).toBe(true);

    let blob: Blob | undefined;
    await act(async () => {
      blob = await result.current.stop();
    });
    if (!blob) {
      throw new Error("Expected a recovered recording blob");
    }
    expect(recorder.stopCalls).toBe(2);
    expect(blob.type).toBe("audio/m4a");
    expect(record.delete).toHaveBeenCalledTimes(1);
    expect(result.current.isRecording()).toBe(false);
    unmount();
  });

  it("recovers an empty recorder URI from the cache directory and cleans the recovered file", async () => {
    const { result, unmount } = renderHook(() => useAudioRecorder());
    const recorder = getRecorder();
    const recoveredUri = "file:///cache/recovered.m4a";
    const listedUri = `${recoveredUri}/`;
    const payload = Uint8Array.from([9, 8, 7]);
    const recoveredRecord = audioFixture.createRecord(btoa(String.fromCharCode(...payload)));
    audioFixture.files.set(recoveredUri, recoveredRecord);
    const listedFile = new audioFixture.FixtureFile(listedUri);
    audioFixture.directoryState.exists = true;
    audioFixture.directoryState.entries = [listedFile];

    await act(async () => {
      await result.current.start();
    });
    recorder.uri = "";

    let blob: Blob | undefined;
    await act(async () => {
      blob = await result.current.stop();
    });
    if (!blob) {
      throw new Error("Expected the cache-recovered blob");
    }
    expect(blob.type).toBe("audio/m4a");
    expect(result.current.isRecording()).toBe(false);
    unmount();
  });
});
