import { describe, expect, it } from "vitest";
import { createLinearIssueSearch } from "../../../plugin-examples/linear/server/linear.js";

function response(status: number): Response {
  return new Response(JSON.stringify({}), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("linear plugin example", () => {
  it.each([
    [401, "Linear rejected LINEAR_API_KEY"],
    [403, "Linear rejected LINEAR_API_KEY"],
    [429, "Linear rate limit reached. Try again shortly"],
    [503, "Linear API request failed with HTTP 503"],
  ])("turns HTTP %s into an actionable search error", async (status, message) => {
    const search = createLinearIssueSearch({
      apiKey: "lin_api_test",
      request: async () => response(status),
    });

    await expect(search.search("ENG-123")).rejects.toThrow(message);
  });

  it("returns no attachment when an exact identifier is not found", async () => {
    let requestBody: unknown;
    const search = createLinearIssueSearch({
      apiKey: "lin_api_test",
      request: async (_input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) => {
        requestBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ data: { issue: null } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });

    await expect(search.search(" eng-404 ")).resolves.toEqual({ items: [] });
    expect(requestBody).toMatchObject({ variables: { id: "ENG-404" } });
  });

  it("uses the fallback description when a search result has no description", async () => {
    const search = createLinearIssueSearch({
      apiKey: "lin_api_test",
      request: async () =>
        new Response(
          JSON.stringify({
            data: {
              issues: {
                nodes: [
                  {
                    id: "issue-1",
                    identifier: "ENG-1",
                    title: "No description",
                    description: null,
                    url: "https://linear.app/acme/issue/ENG-1",
                    priorityLabel: "No priority",
                    state: { name: "Todo" },
                    assignee: null,
                    project: null,
                    labels: { nodes: [] },
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });

    await expect(search.search("description")).resolves.toEqual({
      items: [
        {
          id: "issue-1",
          identifier: "ENG-1",
          title: "No description",
          subtitle: "Todo",
          url: "https://linear.app/acme/issue/ENG-1",
          resourceType: "issue",
          text: [
            "Linear issue ENG-1: No description",
            "URL: https://linear.app/acme/issue/ENG-1",
            "Status: Todo",
            "Priority: No priority",
            "",
            "No description.",
          ].join("\n"),
        },
      ],
    });
  });
});
