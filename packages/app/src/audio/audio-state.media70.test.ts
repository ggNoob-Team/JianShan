import { describe, expect, it, vi } from "vitest";
import { createPlayAudio } from "./play-audio";
import { createPlaybackQueue } from "./playback";
import { playFile, type FilePlaybackStatus, type FilePlayer } from "./file-playback";
import type { AudioPlaybackSource } from "./audio-engine-types";

function filePlayerHarness(options: { play?: () => void } = {}) {
  let listener: ((status: FilePlaybackStatus) => void) | null = null;
  const subscription = { remove: vi.fn() };
  const player: FilePlayer = {
    play: options.play ?? vi.fn(),
    remove: vi.fn(),
    addListener: vi.fn((_event, next) => {
      listener = next;
      return subscription;
    }),
  };
  return {
    player,
    subscription,
    emit(status: FilePlaybackStatus) {
      listener?.(status);
    },
  };
}

describe("audio state media behavior", () => {
  it("rejects invalid audio before invoking the engine and normalizes valid file metadata", async () => {
    const engine = {
      play: vi.fn(async (_file: AudioPlaybackSource, _signal: AbortSignal): Promise<number> => 0),
    };
    const signal = new AbortController().signal;
    const play = createPlayAudio(engine, signal);

    await expect(play({ base64: "not base64", mimeType: "audio/wav" })).rejects.toThrow(
      "Audio must contain a non-empty base64-encoded file",
    );
    await expect(play({ base64: "aGk=", mimeType: "text/plain" })).rejects.toThrow(
      "Audio must have an audio MIME type, such as audio/wav",
    );
    await expect(play({ base64: "aGk=", mimeType: "audio/pcm" })).rejects.toThrow(
      "raw PCM is not supported",
    );
    await play({ base64: "aGk=", mimeType: "audio/WAV; rate=16000 " });
    expect(engine.play).toHaveBeenCalledOnce();
    const [file, passedSignal] = engine.play.mock.calls[0]!;
    expect(file.type).toBe("audio/wav; rate=16000 ");
    expect(file.size).toBe(2);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([0x68, 0x69]));
    expect(passedSignal).toBe(signal);
  });

  it("does not start a queue item after its caller is already aborted", async () => {
    const start = vi.fn(async () => 1);
    const queue = createPlaybackQueue(start);
    const controller = new AbortController();
    controller.abort();
    await expect(queue.play("late", controller.signal)).rejects.toThrow("Playback stopped");
    expect(start).not.toHaveBeenCalled();
  });

  it("clears queued items, releases listeners, and rejects after destruction", async () => {
    const release = vi.fn();
    const queue = createPlaybackQueue<string>(() => new Promise<number>(() => {}), release);
    const first = queue.play("first");
    const second = queue.play("second");
    queue.clearQueue();
    await expect(second).rejects.toThrow("Playback stopped");
    expect(queue.isPlaying()).toBe(true);
    queue.destroy();
    await expect(queue.play("third")).rejects.toThrow("Audio engine destroyed");
    expect(release).not.toHaveBeenCalled();
    void first.catch(() => undefined);
  });

  it("resolves a native file when the player reports completion and releases resources once", async () => {
    const h = filePlayerHarness();
    const signal = new AbortController();
    const playback = playFile(h.player, signal.signal);
    h.emit({ playbackState: "loaded", isLoaded: true, didJustFinish: false, duration: 2.5 });
    h.emit({ playbackState: "loaded", isLoaded: true, didJustFinish: true, duration: 2.5 });
    await expect(playback).resolves.toBe(2.5);
    expect(h.player.play).toHaveBeenCalledOnce();
    expect(h.player.remove).toHaveBeenCalledOnce();
    expect(h.subscription.remove).toHaveBeenCalledOnce();
  });

  it("reports decoder failures and caller cancellation through the same cleanup path", async () => {
    const failed = filePlayerHarness();
    const failure = playFile(failed.player, new AbortController().signal);
    failed.emit({ playbackState: "failed", isLoaded: false, didJustFinish: false, duration: 0 });
    await expect(failure).rejects.toThrow("Audio file could not be decoded");
    expect(failed.player.remove).toHaveBeenCalledOnce();

    const cancelled = filePlayerHarness();
    const controller = new AbortController();
    const stopped = playFile(cancelled.player, controller.signal);
    controller.abort();
    await expect(stopped).rejects.toThrow("Playback stopped");
    expect(cancelled.player.remove).toHaveBeenCalledOnce();
  });
});
