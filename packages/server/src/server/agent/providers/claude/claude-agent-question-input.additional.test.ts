import { describe, expect, test } from "vitest";

import {
  normalizeClaudeAskUserQuestionRequestInput,
  normalizeClaudeAskUserQuestionUpdatedInput,
} from "./agent.js";
import type { AgentMetadata } from "../../agent-sdk-types.js";

describe("Claude question permission input boundaries", () => {
  test("leaves non-question tools and malformed question arrays untouched", () => {
    const input: AgentMetadata = {
      questions: ["malformed question", { question: "  " }],
      requestId: "request-1",
    };

    expect(normalizeClaudeAskUserQuestionRequestInput("Bash", input)).toBe(input);
    expect(normalizeClaudeAskUserQuestionRequestInput("AskUserQuestion", input)).toEqual({
      questions: ["malformed question", { question: "  ", allowOther: true }],
      requestId: "request-1",
    });
  });

  test("ignores blank questions and preserves the provider answer spelling for valid questions", () => {
    const fallback: AgentMetadata = {
      questions: [
        { question: "  ", header: "", allowOther: true },
        { question: "Deploy where?", header: "Target", allowOther: true },
      ],
    };

    expect(
      normalizeClaudeAskUserQuestionUpdatedInput(
        { answers: { "Deploy where?": " staging ", Target: "ignored" } },
        fallback,
      ),
    ).toEqual({
      questions: [
        { question: "  ", header: "" },
        { question: "Deploy where?", header: "Target" },
      ],
      answers: { "Deploy where?": " staging " },
    });
  });

  test("keeps empty answer updates distinct from a missing answer update", () => {
    const fallback: AgentMetadata = {
      questions: [{ question: "Choose a target", header: "Target", allowOther: true }],
      answers: { Target: "release" },
    };

    expect(normalizeClaudeAskUserQuestionUpdatedInput({ answers: {} }, fallback)).toEqual({
      questions: [{ question: "Choose a target", header: "Target" }],
      answers: {},
    });
    expect(normalizeClaudeAskUserQuestionUpdatedInput(undefined, fallback)).toEqual({
      questions: [{ question: "Choose a target", header: "Target" }],
      answers: { Target: "release" },
    });
  });
});
