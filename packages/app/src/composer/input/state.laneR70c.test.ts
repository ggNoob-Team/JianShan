import type { MessagePayload } from "@/composer/types";
import { describe, expect, it, vi } from "vitest";
import {
  applyDictationTranscript,
  runMessageInputKeyboardAction,
  type SendBehavior,
} from "./state";

type KeyboardActions = Parameters<typeof runMessageInputKeyboardAction>[1];

function keyboardActions(overrides: Partial<KeyboardActions> = {}): KeyboardActions & {
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    discardEmptyResult: null,
    focusInput: () => calls.push("focus"),
    isDictationRecording: () => false,
    markTranscriptForSend: () => calls.push("mark"),
    confirmDictation: () => {
      calls.push("confirm");
    },
    cancelDictation: () => {
      calls.push("cancel");
    },
    startDictation: () => {
      calls.push("start");
    },
    toggleRealtimeVoice: () => calls.push("voice"),
    isRealtimeVoiceActive: false,
    toggleRealtimeVoiceMute: () => calls.push("mute"),
    ...overrides,
  };
}

describe("composer input interaction branches", () => {
  it("queues an auto-sent dictation transcript and clears the editor after queueing", () => {
    const replacements: string[] = [];
    const queued: MessagePayload[] = [];

    applyDictationTranscript("spoken words", {
      value: "existing text ",
      defaultSendBehavior: "queue" satisfies SendBehavior,
      isAgentRunning: true,
      onQueue: (payload) => queued.push(payload),
      onSubmit: () => {
        throw new Error("queue mode should not submit directly");
      },
      replaceText: (text) => replacements.push(text),
      attachments: [],
      cwd: "/workspace",
      autoSend: true,
      isSubmitDisabled: false,
    });

    expect(replacements).toEqual(["existing text spoken words", ""]);
    expect(queued).toEqual([
      { text: "existing text spoken words", attachments: [], cwd: "/workspace" },
    ]);
  });

  it("ignores an empty transcript without mutating the editor or submitting", () => {
    const replaceText = vi.fn();
    const onSubmit = vi.fn();

    applyDictationTranscript("", {
      value: "draft",
      defaultSendBehavior: "interrupt",
      isAgentRunning: false,
      onQueue: undefined,
      onSubmit,
      replaceText,
      attachments: [],
      cwd: "/workspace",
      autoSend: true,
      isSubmitDisabled: false,
    });

    expect(replaceText).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("handles voice controls and dictation cancellation as separate keyboard actions", () => {
    const voice = keyboardActions({ isRealtimeVoiceActive: true });
    expect(runMessageInputKeyboardAction("voice-mute-toggle", voice)).toBe(true);
    expect(voice.calls).toEqual(["mute"]);

    const inactiveVoice = keyboardActions();
    expect(runMessageInputKeyboardAction("voice-mute-toggle", inactiveVoice)).toBe(true);
    expect(inactiveVoice.calls).toEqual([]);

    const recording = keyboardActions({
      isDictationRecording: () => true,
    });
    expect(runMessageInputKeyboardAction("dictation-cancel", recording)).toBe(true);
    expect(recording.calls).toEqual(["cancel"]);

    const idle = keyboardActions();
    expect(runMessageInputKeyboardAction("dictation-cancel", idle)).toBe(false);
    expect(idle.calls).toEqual([]);
  });

  it("marks and confirms a recording when send is pressed, but leaves idle send unhandled", () => {
    const recording = keyboardActions({ isDictationRecording: () => true });
    expect(runMessageInputKeyboardAction("send", recording)).toBe(true);
    expect(recording.calls).toEqual(["mark", "confirm"]);

    const idle = keyboardActions();
    expect(runMessageInputKeyboardAction("send", idle)).toBe(false);
    expect(idle.calls).toEqual([]);
  });
});
