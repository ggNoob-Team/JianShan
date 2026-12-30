import { describe, expect, test } from "vitest";

import type { AgentPermissionResponse, AgentProvider } from "../../agent-sdk-types.js";
import { OmpQuestionUi } from "./question-ui.js";
import type { OmpAgentMessage, OmpRuntimeEvent } from "./rpc-types.js";

type UiRequest = Extract<OmpRuntimeEvent, { type: "extension_ui_request" }>;

function selectRequest(id: string, title: string, options: string[]): UiRequest {
  return { type: "extension_ui_request", id, method: "select", title, options };
}

const provider: AgentProvider = "omp";

describe("OMP question UI lane O70h", () => {
  test("maps a multi-select ask and completes each selection step", () => {
    const ui = new OmpQuestionUi();
    const responses: Array<{ id: string; value?: string; cancelled?: boolean }> = [];
    const send = (
      id: string,
      response: { value?: string; confirmed?: boolean; cancelled?: boolean },
    ) => {
      responses.push({ id, value: response.value, cancelled: response.cancelled });
    };
    ui.start("ask", {
      questions: [
        {
          question: "Which files should be changed?",
          options: [{ label: "Alpha", description: "First group" }, { label: "Beta" }],
          multi: true,
        },
      ],
    });

    const request = ui.handleRequest(
      selectRequest("ask-1", "Which files should be changed?", [
        "Alpha",
        "Beta",
        "Other (type your own)",
      ]),
      provider,
      send,
    );
    expect(request).toEqual({
      id: "ask-1",
      provider,
      name: "OMP ask",
      kind: "question",
      title: "Which files should be changed?",
      input: {
        questions: [
          {
            question: "Which files should be changed?",
            header: "Response",
            options: [{ label: "Alpha", description: "First group" }, { label: "Beta" }],
            multiSelect: true,
            allowOther: true,
          },
        ],
      },
      metadata: {
        ompAsk: true,
        answerHeader: "Response",
        optionLabels: ["Alpha", "Beta"],
      },
    });
    if (!request) throw new Error("Expected an ask permission request");

    const answer: AgentPermissionResponse = {
      behavior: "allow",
      updatedInput: { answers: { Response: "Alpha, Beta" } },
    };
    ui.respond(request, answer, send);
    ui.handleRequest(
      selectRequest("ask-2", "Which files should be changed?", ["Beta", "Other (type your own)"]),
      provider,
      send,
    );
    ui.handleRequest(
      selectRequest("ask-3", "Which files should be changed?", ["Next Done selecting"]),
      provider,
      send,
    );

    expect(responses).toEqual([
      { id: "ask-1", value: "Alpha" },
      { id: "ask-2", value: "Beta" },
      { id: "ask-3", value: "Next Done selecting" },
    ]);
  });

  test("maps generic confirm/input requests and cancels denied answers", () => {
    const ui = new OmpQuestionUi();
    const responses: Array<{
      id: string;
      value?: string;
      confirmed?: boolean;
      cancelled?: boolean;
    }> = [];
    const send = (
      id: string,
      response: { value?: string; confirmed?: boolean; cancelled?: boolean },
    ) => {
      responses.push({ id, ...response });
    };

    const confirm = ui.handleRequest(
      {
        type: "extension_ui_request",
        id: "confirm-1",
        method: "confirm",
        title: "Delete?",
        message: "Really delete?",
      },
      provider,
      send,
    );
    expect(confirm).toMatchObject({
      id: "confirm-1",
      title: "Delete?\n\nReally delete?",
      input: { questions: [{ options: [{ label: "Yes" }, { label: "No" }] }] },
    });
    if (!confirm) throw new Error("Expected confirm request");
    ui.respond(
      confirm,
      { behavior: "allow", updatedInput: { answers: { Response: "Yes" } } },
      send,
    );

    const input = ui.handleRequest(
      {
        type: "extension_ui_request",
        id: "input-1",
        method: "input",
        title: "Comment",
        placeholder: "optional",
      },
      provider,
      send,
    );
    expect(input).toMatchObject({
      id: "input-1",
      title: "Optional comment",
      input: { questions: [{ allowEmpty: true, dismissLabel: "Skip", placeholder: "optional" }] },
    });
    if (!input) throw new Error("Expected input request");
    ui.respond(input, { behavior: "deny" }, send);

    expect(responses).toEqual([
      { id: "confirm-1", confirmed: true },
      { id: "input-1", cancelled: true },
    ]);
  });

  test("observes ask tool messages and clears pending questions on finish", () => {
    const ui = new OmpQuestionUi();
    const message: OmpAgentMessage = {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "ask-call",
          name: "ask",
          arguments: {
            questions: [{ question: "Pick", options: [{ label: "One" }], multiSelect: false }],
          },
        },
      ],
    };
    ui.observeMessage(message);
    expect(
      ui.handleRequest(
        selectRequest("pick-1", "Pick", ["One", "Other (type your own)"]),
        provider,
        () => undefined,
      ),
    ).toMatchObject({ title: "Pick" });
    ui.finish("ask");
    expect(
      ui.handleRequest(
        selectRequest("pick-2", "Pick", ["One", "Other (type your own)"]),
        provider,
        () => undefined,
      ),
    ).toEqual({
      id: "pick-2",
      provider,
      name: "OMP select",
      kind: "question",
      title: "Pick",
      input: {
        questions: [
          {
            question: "Pick",
            header: "Response",
            options: [{ label: "One" }, { label: "Other (type your own)" }],
            multiSelect: false,
          },
        ],
      },
      metadata: { extensionUiMethod: "select", answerHeader: "Response" },
    });
  });
});
