import { describe, expect, it } from "vitest";
import { Commands } from "./commands.js";
import { MuseError } from "./errors.js";

interface MockHost {
  requested: string[];
  compacted: string[];
  request(method: string): Promise<unknown>;
  command(method: string): Promise<unknown>;
}

function commands(host: MockHost, events: unknown[]) {
  return Reflect.construct(Commands, [
    host,
    "native-session",
    "paseo-session",
    (event: unknown) => events.push(event),
  ]);
}

describe("Muse command normalization", () => {
  it("publishes compact and refreshed skill commands", async () => {
    const host: MockHost = {
      requested: [],
      compacted: [],
      async request(method) {
        this.requested.push(method);
        return {
          skills: [
            { selector: "compact", description: "native compact" },
            { selector: "review", description: "Review changes", argumentHint: "[scope]" },
          ],
        };
      },
      async command(method) {
        this.compacted.push(method);
        return {};
      },
    };
    const events: unknown[] = [];
    const instance = commands(host, events);

    await instance.refresh();

    expect(host.requested).toEqual(["skill/list"]);
    expect(events).toEqual([
      {
        type: "session.commands",
        sessionId: "paseo-session",
        commands: [
          { name: "compact", description: "Compact conversation context" },
          { name: "review", description: "Review changes", argumentHint: "[scope]" },
        ],
      },
    ]);
    expect(instance.input({ name: "review", arguments: "files" })).toEqual({
      type: "skill",
      selector: "review",
      arguments: "files",
    });
  });

  it("rejects commands that were not published by the skill list", async () => {
    const host: MockHost = {
      requested: [],
      compacted: [],
      async request() {
        return { skills: [] };
      },
      async command() {
        return {};
      },
    };
    const instance = commands(host, []);
    await instance.refresh();

    expect(() => instance.input({ name: "missing", arguments: "" })).toThrow(MuseError);
    expect(() => instance.input({ name: "missing", arguments: "" })).toThrow(
      "Muse skill is unavailable: missing",
    );
  });

  it("handles compact locally and ignores unrelated prompt inputs", async () => {
    const host: MockHost = {
      requested: [],
      compacted: [],
      async request() {
        return { skills: [] };
      },
      async command(method) {
        this.compacted.push(method);
        return {};
      },
    };
    const events: unknown[] = [];
    const instance = commands(host, events);

    await expect(
      instance.compact({
        clientMessageId: "message-1",
        delivery: "auto",
        input: { type: "message", content: [{ type: "text", text: "hello" }] },
      }),
    ).resolves.toBe(false);
    await expect(
      instance.compact({
        clientMessageId: "message-2",
        delivery: "auto",
        input: { type: "command", name: "compact", arguments: "" },
      }),
    ).resolves.toBe(true);
    expect(host.compacted).toEqual(["session/compact"]);
    expect(events).toContainEqual({
      type: "session.prompt_result",
      sessionId: "paseo-session",
      clientMessageId: "message-2",
      result: { type: "completed" },
    });
  });
});
