import { describe, expect, test } from "vitest";

import { CodexAsyncQuestions, codexAsyncQuestionToTimeline } from "./async-questions.js";

const item = {
  type: "agentMessage",
  id: "question-1",
  delivery: "async",
  questions: [{ title: "Choose a color", options: ["Blue", "Green"] }],
};

describe("Codex async question transcript state", () => {
  test("deduplicates received questions and exposes pending permission cards", () => {
    const questions = new CodexAsyncQuestions([]);

    expect(questions.receive(item)).toEqual({
      id: "permission-question-1",
      provider: "codex",
      name: "request_user_input_async",
      kind: "question",
      title: "Question",
      input: {
        questions: [
          {
            id: "0",
            header: "Question 1",
            question: "Choose a color",
            options: [{ label: "Blue" }, { label: "Green" }],
            isOther: true,
          },
        ],
      },
    });
    expect(questions.receive(item)).toBeNull();
    expect(questions.pending()).toHaveLength(1);
    expect(questions.hasPending("permission-question-1")).toBe(true);
  });

  test("commits answers only when the completion callback runs", () => {
    const questions = new CodexAsyncQuestions([]);
    questions.receive(item);
    const prepared = questions.prepareResponse("permission-question-1", {
      behavior: "allow",
      updatedInput: { answers: { "Question 1": " Green " } },
    });

    expect(prepared.prompt).toBe("Answers to your questions:\n\nChoose a color\nGreen");
    expect(questions.pending()).toHaveLength(1);
    expect(prepared.complete()).toEqual({
      type: "tool_call",
      callId: "question-1",
      name: "request_user_input_async",
      status: "completed",
      error: null,
      detail: { type: "plain_text", icon: "brain", text: "Choose a color\nGreen" },
    });
    expect(questions.pending()).toEqual([]);
    expect(questions.timeline("question-1")).toEqual({
      type: "tool_call",
      callId: "question-1",
      name: "request_user_input_async",
      status: "completed",
      error: null,
      detail: { type: "plain_text", icon: "brain", text: "Choose a color\nGreen" },
    });
  });

  test("renders dismissed history and rejects incomplete answers", () => {
    const questions = new CodexAsyncQuestions([]);
    questions.receive(item);
    const dismissed = questions.prepareResponse("permission-question-1", { behavior: "deny" });
    expect(dismissed.complete().detail).toEqual({
      type: "plain_text",
      icon: "brain",
      text: "Choose a color\nBlue, Green\n\nDismissed",
    });

    const second = new CodexAsyncQuestions([]);
    second.receive({ ...item, id: "question-2" });
    expect(() =>
      second.prepareResponse("permission-question-2", {
        behavior: "allow",
        updatedInput: { answers: {} },
      }),
    ).toThrow("Answer Question 1 before submitting");
    expect(codexAsyncQuestionToTimeline(item)).toEqual({
      type: "tool_call",
      callId: "question-1",
      name: "request_user_input_async",
      status: "completed",
      error: null,
      detail: { type: "plain_text", icon: "brain", text: "Choose a color\nBlue, Green" },
    });
  });
});
