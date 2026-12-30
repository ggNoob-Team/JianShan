import { describe, expect, it } from "vitest";
import type { CheckoutPrStatusResponse } from "@getpaseo/protocol/messages";
import { getPullRequestIdentity, resolvePullRequestContentState } from "./state";

function status(
  overrides: Partial<CheckoutPrStatusResponse["payload"]["status"] & object> = {},
): NonNullable<CheckoutPrStatusResponse["payload"]["status"]> {
  return {
    forge: "github",
    url: "https://github.com/acme/paseo/pull/42",
    title: "Improve tabs",
    state: "open",
    baseRefName: "main",
    headRefName: "feature/tabs",
    isMerged: false,
    isDraft: false,
    mergeable: "MERGEABLE",
    checks: [],
    repoOwner: "acme",
    repoName: "paseo",
    github: undefined,
    forgeSpecific: undefined,
    ...overrides,
  };
}

describe("pull request panel state", () => {
  it("prefers a trimmed URL as the stable identity", () => {
    expect(getPullRequestIdentity(status({ url: "  https://example.test/pr/42  " }))).toBe(
      "url:https://example.test/pr/42",
    );
  });

  it("builds a forge repository identity when no URL is available", () => {
    expect(
      getPullRequestIdentity(
        status({ url: "", number: 42, forge: "gitlab", repoOwner: "acme", repoName: "paseo" }),
      ),
    ).toBe("repo:gitlab:acme/paseo#42");
    expect(getPullRequestIdentity(status({ url: "", number: undefined }))).toBeNull();
    expect(getPullRequestIdentity(null)).toBeNull();
  });

  it.each([
    [{ data: { id: 1 }, error: null, isLoading: false }, "ready"],
    [{ data: null, error: new Error("no access"), isLoading: false }, "error"],
    [{ data: null, error: null, isLoading: true }, "loading"],
    [{ data: null, error: null, isLoading: false }, "empty"],
  ] as const)("resolves %s content state", (input, expected) => {
    expect(resolvePullRequestContentState(input)).toBe(expected);
  });
});
