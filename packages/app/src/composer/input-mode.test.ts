import { describe, expect, it } from "vitest";
import { resolveComposerInputMode } from "./input-mode";

describe("composer input mode presentation", () => {
  it("enables the complete chat composer surface", () => {
    expect(resolveComposerInputMode("chat")).toEqual({
      showAttachments: true,
      showVoice: true,
      showAutocomplete: true,
      showAgentControls: true,
      showUsage: true,
      runsClientCommands: true,
      isMonospace: false,
      accessibilityLabelKey: "composer.input.accessibilityLabel",
    });
  });

  it("turns chat affordances into terminal-safe argv input", () => {
    expect(resolveComposerInputMode("terminal")).toEqual({
      showAttachments: false,
      showVoice: false,
      showAutocomplete: false,
      showAgentControls: false,
      showUsage: false,
      runsClientCommands: true,
      isMonospace: true,
      accessibilityLabelKey: "composer.input.terminalAccessibilityLabel",
    });
  });
});
