import { describe, expect, it, vi } from "vitest";
import { DEFAULT_DESKTOP_SETTINGS } from "../settings/desktop-settings.js";
import {
  createQuitLifecycle,
  registerExternalQuitSignals,
  stopDesktopManagedDaemonOnQuitIfNeeded,
} from "./quit-lifecycle.js";

function flushQuitWork(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

describe("quit lifecycle upstream exit state machine", () => {
  it("continues through daemon-stop and update failures before exiting once", async () => {
    const events: string[] = [];
    const stopError = new Error("daemon stop failed");
    const updateError = new Error("update validation failed");
    const lifecycle = createQuitLifecycle({
      app: { exit: (code) => events.push(`exit:${code}`) },
      closeTransportSessions: () => events.push("close-transports"),
      stopDesktopManagedDaemonIfNeeded: async () => {
        events.push("stop-daemon");
        throw stopError;
      },
      installAppUpdateOnQuit: async () => {
        events.push("check-update");
        throw updateError;
      },
      createUpdateDeadlineSignal: () => new AbortController().signal,
      onStopError: (error) => events.push(`stop-error:${error === stopError}`),
      onUpdateError: (error) => events.push(`update-error:${error === updateError}`),
    });

    lifecycle.handleBeforeQuit({
      preventDefault: () => events.push("prevent-default"),
    });
    await flushQuitWork();
    await flushQuitWork();

    expect(events).toEqual([
      "close-transports",
      "prevent-default",
      "stop-daemon",
      "stop-error:true",
      "check-update",
      "update-error:true",
      "exit:0",
    ]);

    lifecycle.handleBeforeQuit({
      preventDefault: () => events.push("second-prevent-default"),
    });
    await flushQuitWork();
    expect(events.filter((event) => event === "exit:0")).toEqual(["exit:0"]);
    expect(events).not.toContain("second-prevent-default");
  });

  it("treats a repeated quit as update handoff and closes transport sessions for both attempts", async () => {
    const exits: number[] = [];
    const closeTransportSessions = vi.fn();
    let prevented = 0;
    const lifecycle = createQuitLifecycle({
      app: { exit: (code) => exits.push(code) },
      closeTransportSessions,
      stopDesktopManagedDaemonIfNeeded: async () => false,
      installAppUpdateOnQuit: async () => true,
      createUpdateDeadlineSignal: () => new AbortController().signal,
      onStopError: () => undefined,
      onUpdateError: () => undefined,
    });

    lifecycle.handleBeforeQuit({ preventDefault: () => (prevented += 1) });
    await flushQuitWork();
    lifecycle.handleBeforeQuit({ preventDefault: () => (prevented += 1) });
    await flushQuitWork();

    expect(prevented).toBe(1);
    expect(closeTransportSessions).toHaveBeenCalledTimes(2);
    expect(exits).toEqual([]);
  });

  it("registers each external termination signal but quits only once", () => {
    const listeners = new Map<NodeJS.Signals, () => void>();
    const quit = vi.fn();
    registerExternalQuitSignals({
      signals: {
        on: (signal, listener) => {
          listeners.set(signal, listener);
        },
      },
      quit,
    });

    expect([...listeners.keys()]).toEqual(["SIGHUP", "SIGINT", "SIGTERM"]);
    listeners.get("SIGINT")?.();
    listeners.get("SIGTERM")?.();
    listeners.get("SIGHUP")?.();
    expect(quit).toHaveBeenCalledExactlyOnceWith();
  });

  it("does not inspect or stop a daemon when settings keep it alive after quit", async () => {
    const inspect = vi.fn(() => true);
    const stop = vi.fn(async () => undefined);
    const feedback = vi.fn();
    const stopped = await stopDesktopManagedDaemonOnQuitIfNeeded({
      settingsStore: {
        get: async () => ({
          ...DEFAULT_DESKTOP_SETTINGS,
          daemon: {
            ...DEFAULT_DESKTOP_SETTINGS.daemon,
            keepRunningAfterQuit: true,
          },
        }),
      },
      isDesktopManagedDaemonRunning: inspect,
      stopDaemon: stop,
      showShutdownFeedback: feedback,
    });

    expect(stopped).toBe(false);
    expect(inspect).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(feedback).not.toHaveBeenCalled();
  });
});
