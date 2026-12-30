import { describe, expect, it } from "vitest";

import type { AgentSlashCommand } from "../../../agent-sdk-types.js";
import { prepareOpenCodePrompt } from "./prompt-input.js";

const COMMANDS: readonly AgentSlashCommand[] = [
  { name: "review", description: "Review", argumentHint: "", kind: "command" },
  { name: "docs", description: "Docs", argumentHint: "", kind: "skill" },
  { name: "nested/docs", description: "Nested", argumentHint: "", kind: "command" },
];

describe("OpenCode prompt input compatibility", () => {
  it("builds prompt files for text, image, and non-user attachment blocks", async () => {
    const result = await prepareOpenCodePrompt(
      [
        { type: "text", text: "Inspect the attached screenshot" },
        { type: "image", mimeType: "image/jpeg", data: "encoded" },
        {
          type: "text",
          mimeType: "text/plain",
          contextKind: "chat_history",
          text: "Earlier context",
        },
      ],
      async () => COMMANDS,
    );
    expect(result).toEqual({
      kind: "prompt",
      text: "Inspect the attached screenshot\nEarlier context",
      files: [{ uri: "data:image/jpeg;base64,encoded" }],
    });
  });

  it("dispatches a leading command while preserving skill mentions in arguments", async () => {
    await expect(
      prepareOpenCodePrompt("/review src/App.ts /docs", async () => COMMANDS),
    ).resolves.toEqual({
      kind: "command",
      name: "review",
      text: "src/App.ts @docs",
      files: [],
      skills: [{ id: "docs", mention: { start: 11, end: 16, text: "@docs" } }],
    });
    await expect(
      prepareOpenCodePrompt("/nested/docs release notes", async () => COMMANDS),
    ).resolves.toEqual({
      kind: "command",
      name: "nested/docs",
      text: "release notes",
      files: [],
    });
  });

  it("keeps unknown slash input literal and avoids command discovery when no candidate exists", async () => {
    let loads = 0;
    const load = async () => {
      loads += 1;
      return COMMANDS;
    };
    await expect(prepareOpenCodePrompt("plain text /path/to/file", load)).resolves.toEqual({
      kind: "prompt",
      text: "plain text /path/to/file",
      files: [],
    });
    await expect(prepareOpenCodePrompt("/unknown command", load)).resolves.toEqual({
      kind: "prompt",
      text: "/unknown command",
      files: [],
    });
    expect(loads).toBe(1);
  });

  it("does not reinterpret code fences or inline code as skills", async () => {
    const prompt = "Run `ls /docs`\n```sh\ncat /docs\n```\nThen open /docs.";
    await expect(prepareOpenCodePrompt(prompt, async () => COMMANDS)).resolves.toEqual({
      kind: "prompt",
      text: "Run `ls /docs`\n```sh\ncat /docs\n```\nThen open @docs.",
      files: [],
      skills: [{ id: "docs", mention: { start: 45, end: 50, text: "@docs" } }],
    });
  });
});
