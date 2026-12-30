import type { CreateElicitationRequest } from "@agentclientprotocol/sdk";
import { describe, expect, test } from "vitest";
import { AcpFormElicitation } from "./elicitation.js";

function request(
  properties: Record<string, unknown>,
  options: { title?: string; message?: string; required?: string[] } = {},
): CreateElicitationRequest {
  return {
    sessionId: "offline-session",
    mode: "form",
    message: options.message ?? "Choose an option",
    requestedSchema: {
      type: "object",
      properties,
      ...(options.title ? { title: options.title } : {}),
      ...(options.required ? { required: options.required } : {}),
    },
  } satisfies CreateElicitationRequest;
}

describe("offline ACP form elicitation user choices", () => {
  test("maps a required select with a sibling other field and accepts both choices", () => {
    const form = AcpFormElicitation.parse(
      request(
        {
          mode: {
            type: "string",
            title: "Mode",
            enum: ["fast", "safe"],
          },
          mode_other: { type: "string", title: "Other mode", description: "Describe another mode" },
        },
        { title: "Execution mode", required: ["mode"] },
      ),
      { toolName: "offline_question" },
    );
    expect(form).not.toBeNull();
    if (!form) throw new Error("Expected a parsed elicitation form");
    expect(form.request).toEqual({
      name: "offline_question",
      kind: "question",
      title: "Execution mode",
      description: "Choose an option",
      input: {
        questions: [
          {
            id: "mode",
            header: "Question 1",
            question: "Mode",
            options: [{ label: "fast" }, { label: "safe" }],
            multiSelect: false,
            allowOther: false,
            allowEmpty: false,
          },
          {
            id: "mode_other",
            header: "Other mode",
            question: "Describe another mode",
            options: [],
            multiSelect: false,
            allowOther: true,
            allowEmpty: true,
          },
        ],
      },
    });
    expect(
      form.respond({ behavior: "allow", updatedInput: { answers: { "Question 1": "safe" } } }),
    ).toEqual({
      action: "accept",
      content: { mode: "safe" },
    });
    expect(
      form.respond({
        behavior: "allow",
        updatedInput: { answers: { "Question 1": "safe", "Other mode": "custom" } },
      }),
    ).toEqual({
      action: "accept",
      content: { mode: "safe", mode_other: "custom" },
    });
  });

  test("maps optional free text as Skip and declines missing or denied answers", () => {
    const form = AcpFormElicitation.parse(
      request({ note: { type: "string", title: "Note", description: "Optional comment" } }),
    );
    expect(form).not.toBeNull();
    if (!form) throw new Error("Expected a parsed optional form");
    expect(form.request.input).toEqual({
      questions: [
        {
          id: "note",
          header: "Note",
          question: "Optional comment",
          options: [],
          multiSelect: false,
          allowOther: true,
          allowEmpty: true,
          dismissLabel: "Skip",
        },
      ],
    });
    expect(form.respond({ behavior: "allow" })).toEqual({ action: "accept", content: {} });
    expect(form.respond({ behavior: "deny", message: "not now" })).toEqual({ action: "decline" });
  });

  test("rejects unsupported schemas and invalid closed-choice answers without throwing", () => {
    expect(
      AcpFormElicitation.parse(request({ amount: { type: "number", title: "Amount" } })),
    ).toBeNull();
    const form = AcpFormElicitation.parse(
      request(
        { choice: { type: "string", title: "Choice", enum: ["A", "B"] } },
        { required: ["choice"] },
      ),
    );
    expect(form).not.toBeNull();
    if (!form) throw new Error("Expected a parsed closed-choice form");
    expect(
      form.respond({ behavior: "allow", updatedInput: { answers: { Question: "unknown" } } }),
    ).toEqual({
      action: "decline",
    });
  });
});
