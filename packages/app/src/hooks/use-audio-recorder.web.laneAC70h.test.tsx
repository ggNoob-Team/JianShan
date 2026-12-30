/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAudioRecorder } from "./use-audio-recorder.web";

class FixtureTrack {
  readonly stop = vi.fn();
}

class FixtureStream {
  readonly track = new FixtureTrack();

  getTracks(): FixtureTrack[] {
    return [this.track];
  }
}

class FixtureBlobEvent extends Event {
  readonly data: Blob;
  readonly timecode = 0;

  constructor(data: Blob) {
    super("dataavailable");
    this.data = data;
  }
}

class FixtureRecorderErrorEvent extends Event {
  readonly error: Error;

  constructor(error: Error) {
    super("error");
    this.error = error;
  }
}

class FixtureMediaRecorder extends EventTarget {
  static instances: FixtureMediaRecorder[] = [];
  static supportedMimeType = "audio/webm;codecs=opus";
  static failNextConstruction = false;

  static isTypeSupported(type: string): boolean {
    return type === FixtureMediaRecorder.supportedMimeType;
  }

  readonly options: MediaRecorderOptions;
  readonly mimeType = FixtureMediaRecorder.supportedMimeType;
  readonly stream: FixtureStream;
  readonly startCalls: Array<number | undefined> = [];
  readonly stopCalls: number[] = [];
  state: RecordingState = "inactive";
  ondataavailable: ((event: BlobEvent) => void) | null = null;

  constructor(stream: FixtureStream, options: MediaRecorderOptions) {
    super();
    if (FixtureMediaRecorder.failNextConstruction) {
      FixtureMediaRecorder.failNextConstruction = false;
      throw new Error("recorder unavailable");
    }
    this.stream = stream;
    this.options = options;
    FixtureMediaRecorder.instances.push(this);
  }

  start(timeslice?: number): void {
    this.startCalls.push(timeslice);
    this.state = "recording";
  }

  stop(): void {
    this.stopCalls.push(this.stopCalls.length + 1);
    this.state = "inactive";
  }

  emitData(data: Blob): void {
    this.ondataavailable?.(new FixtureBlobEvent(data));
  }

  emitStop(): void {
    this.dispatchEvent(new Event("stop"));
  }

  emitError(error: Error): void {
    this.dispatchEvent(new FixtureRecorderErrorEvent(error));
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolvePromise: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  if (!resolvePromise) {
    throw new Error("Expected deferred resolver");
  }
  return { promise, resolve: resolvePromise };
}

const streamQueue: FixtureStream[] = [];
const getUserMedia = vi.fn(async () => streamQueue.shift() ?? new FixtureStream());

function installBrowserFixtures(): void {
  FixtureMediaRecorder.instances = [];
  FixtureMediaRecorder.failNextConstruction = false;
  streamQueue.length = 0;
  getUserMedia.mockImplementation(async () => streamQueue.shift() ?? new FixtureStream());

  vi.stubGlobal("MediaRecorder", FixtureMediaRecorder);
  Object.defineProperty(window, "MediaRecorder", {
    configurable: true,
    value: FixtureMediaRecorder,
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  Object.defineProperty(window, "isSecureContext", {
    configurable: true,
    value: true,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  getUserMedia.mockReset();
});

describe("useAudioRecorder web device lifecycle lane AC70h", () => {
  beforeEach(installBrowserFixtures);

  it("stops one device completely before switching to and recording from the next device", async () => {
    const firstStream = new FixtureStream();
    const secondStream = new FixtureStream();
    streamQueue.push(firstStream, secondStream);
    const { result, unmount } = renderHook(() => useAudioRecorder());

    await act(async () => {
      await result.current.start();
    });
    const firstRecorder = FixtureMediaRecorder.instances[0];
    if (!firstRecorder) {
      throw new Error("Expected first recorder");
    }
    expect(firstRecorder.stream).toBe(firstStream);
    expect(firstRecorder.options).toEqual({ mimeType: "audio/webm;codecs=opus" });
    expect(firstRecorder.startCalls).toEqual([undefined]);
    expect(result.current.isRecording()).toBe(true);

    const firstChunk = new Blob(["first"], { type: "audio/webm" });
    firstRecorder.emitData(firstChunk);
    let firstBlob!: Blob;
    await act(async () => {
      const firstStop = result.current.stop();
      firstRecorder.emitStop();
      firstBlob = await firstStop;
    });
    expect(firstBlob.size).toBe(firstChunk.size);
    expect(firstBlob.type).toBe("audio/webm;codecs=opus");
    expect(firstStream.track.stop).toHaveBeenCalledTimes(1);
    expect(result.current.isRecording()).toBe(false);

    await act(async () => {
      await result.current.start();
    });
    const secondRecorder = FixtureMediaRecorder.instances[1];
    if (!secondRecorder) {
      throw new Error("Expected second recorder");
    }
    expect(secondRecorder.stream).toBe(secondStream);
    expect(secondRecorder.startCalls).toEqual([undefined]);
    expect(firstStream.track.stop).toHaveBeenCalledTimes(1);
    expect(secondStream.track.stop).not.toHaveBeenCalled();
    expect(result.current.isRecording()).toBe(true);

    await act(async () => {
      const secondStop = result.current.stop();
      secondRecorder.emitStop();
      await secondStop;
    });
    expect(secondStream.track.stop).toHaveBeenCalledTimes(1);
    expect(result.current.isRecording()).toBe(false);
    unmount();
  });

  it("cancels a pending device request and releases its late stream without creating a recorder", async () => {
    const pending = deferred<FixtureStream>();
    getUserMedia.mockImplementationOnce(async () => pending.promise);
    const { result, unmount } = renderHook(() => useAudioRecorder());

    const starting = result.current.start();
    await expect(
      act(async () => {
        await result.current.stop();
      }),
    ).rejects.toThrow("Not recording");

    const lateStream = new FixtureStream();
    pending.resolve(lateStream);
    await act(async () => {
      await starting;
    });

    expect(lateStream.track.stop).toHaveBeenCalledTimes(1);
    expect(FixtureMediaRecorder.instances).toHaveLength(0);
    expect(result.current.isRecording()).toBe(false);
    unmount();
  });

  it("cleans up a stream when recorder construction fails and recovers on the next start", async () => {
    const failedStream = new FixtureStream();
    const recoveredStream = new FixtureStream();
    streamQueue.push(failedStream, recoveredStream);
    FixtureMediaRecorder.failNextConstruction = true;
    const { result, unmount } = renderHook(() => useAudioRecorder());

    await expect(
      act(async () => {
        await result.current.start();
      }),
    ).rejects.toThrow("Failed to initialize recorder: recorder unavailable");
    expect(failedStream.track.stop).toHaveBeenCalledTimes(1);
    expect(FixtureMediaRecorder.instances).toHaveLength(0);
    expect(result.current.isRecording()).toBe(false);

    await act(async () => {
      await result.current.start();
    });
    const recoveredRecorder = FixtureMediaRecorder.instances[0];
    if (!recoveredRecorder) {
      throw new Error("Expected recovered recorder");
    }
    expect(recoveredRecorder.stream).toBe(recoveredStream);
    expect(result.current.isRecording()).toBe(true);

    await act(async () => {
      const stopping = result.current.stop();
      recoveredRecorder.emitStop();
      await stopping;
    });
    expect(recoveredStream.track.stop).toHaveBeenCalledTimes(1);
    expect(result.current.isRecording()).toBe(false);
    unmount();
  });

  it("rejects a recorder stop error, clears device state, and releases everything on unmount", async () => {
    const errorStream = new FixtureStream();
    streamQueue.push(errorStream);
    const { result, unmount } = renderHook(() => useAudioRecorder());

    await act(async () => {
      await result.current.start();
    });
    const recorder = FixtureMediaRecorder.instances[0];
    if (!recorder) {
      throw new Error("Expected recorder");
    }

    const stopError = new Error("device stopped unexpectedly");
    await act(async () => {
      const stopping = result.current.stop();
      recorder.emitError(stopError);
      await expect(stopping).rejects.toBe(stopError);
    });
    expect(errorStream.track.stop).toHaveBeenCalledTimes(1);
    expect(result.current.isRecording()).toBe(false);

    const cleanupStream = new FixtureStream();
    streamQueue.push(cleanupStream);
    await act(async () => {
      await result.current.start();
    });
    const cleanupRecorder = FixtureMediaRecorder.instances[1];
    if (!cleanupRecorder) {
      throw new Error("Expected cleanup recorder");
    }
    unmount();
    expect(cleanupRecorder.stopCalls).toEqual([1]);
    expect(cleanupStream.track.stop).toHaveBeenCalledTimes(1);
  });
});
