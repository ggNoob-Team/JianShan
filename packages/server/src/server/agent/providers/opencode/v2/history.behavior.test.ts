import { OpenCode, type SessionMessageInfo } from "@opencode/client";
import { describe, expect, test } from "vitest";

import { messages } from "./history.js";

function userMessage(id: string, text: string): SessionMessageInfo {
  return { id, type: "user", text, time: { created: 1 } };
}

describe("OpenCode v2 history pagination", () => {
  test("uses the real typed client and follows the server cursor through an in-memory fetch transport", async () => {
    const requests: Array<{
      pathname: string;
      order: string | null;
      cursor: string | null;
      limit: string | null;
    }> = [];
    const client = OpenCode.make({
      baseUrl: "http://opencode.test",
      fetch: async (input) => {
        const url = new URL(input.toString());
        requests.push({
          pathname: url.pathname,
          order: url.searchParams.get("order"),
          cursor: url.searchParams.get("cursor"),
          limit: url.searchParams.get("limit"),
        });
        const page = url.searchParams.get("cursor")
          ? { data: [userMessage("second", "two")], cursor: { next: null } }
          : { data: [userMessage("first", "one")], cursor: { next: "page-2" } };
        return new Response(JSON.stringify(page), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    const result = await messages(client, "session-1");

    expect(requests).toEqual([
      { pathname: "/api/session/session-1/message", order: "asc", cursor: null, limit: "100" },
      { pathname: "/api/session/session-1/message", order: null, cursor: "page-2", limit: "100" },
    ]);
    expect(result.map((message) => message.id)).toEqual(["first", "second"]);
  });

  test("stops after a typed response with no next cursor", async () => {
    let calls = 0;
    const client = OpenCode.make({
      baseUrl: "http://opencode.test",
      fetch: async () => {
        calls += 1;
        return new Response(JSON.stringify({ data: [userMessage("only", "one")], cursor: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    await expect(messages(client, "session-2")).resolves.toEqual([userMessage("only", "one")]);
    expect(calls).toBe(1);
  });
});
