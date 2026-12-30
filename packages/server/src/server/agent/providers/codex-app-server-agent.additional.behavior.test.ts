import { describe, expect, test } from "vitest";

import {
  codexAppServerTurnInputFromPrompt,
  threadItemToTimeline,
} from "./codex-app-server-agent.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";

describe("Codex app-server mapping boundaries", () => {
  test("keeps text separated around skills and joins attachment text to the preceding text block", async () => {
    const result = await codexAppServerTurnInputFromPrompt(
      [
        { type: "text", text: "Inspect" },
        {
          type: "github_issue",
          mimeType: "application/github-issue",
          number: 7,
          title: "Bug",
          url: "https://github.com/paseo/example/issues/7",
        },
        { type: "skill", name: "review", path: "/tmp/skills/review/SKILL.md" },
        { type: "text", text: "the fix" },
      ],
      createTestLogger(),
    );

    expect(result).toEqual([
      { type: "text", text: "Inspect", text_elements: [] },
      {
        type: "text",
        text: "\n\nGitHub Issue #7: Bug\nhttps://github.com/paseo/example/issues/7",
        text_elements: [],
      },
      { type: "skill", name: "review", path: "/tmp/skills/review/SKILL.md" },
      { type: "text", text: "the fix", text_elements: [] },
    ]);
  });

  test("maps completed and failed Codex tool envelopes without losing their native status", async () => {
    expect(
      await threadItemToTimeline({
        type: "commandExecution",
        id: "cmd-complete",
        command: "pwd",
        status: "completed",
        aggregatedOutput: "/workspace/project",
        exitCode: 0,
      }),
    ).toMatchObject({ type: "tool_call", callId: "cmd-complete", status: "completed" });

    expect(
      await threadItemToTimeline({
        type: "commandExecution",
        id: "cmd-failed",
        command: "false",
        status: "failed",
        aggregatedOutput: "",
        exitCode: 1,
      }),
    ).toMatchObject({
      type: "tool_call",
      callId: "cmd-failed",
      status: "failed",
      error: expect.objectContaining({ message: expect.any(String) }),
    });
  });
});
