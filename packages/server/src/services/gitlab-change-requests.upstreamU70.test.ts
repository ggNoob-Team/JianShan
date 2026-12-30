import { afterEach, describe, expect, test, vi } from "vitest";
import { createGitLabService, type GlabCommandRunner } from "./gitlab-service.js";

function httpJson(
  body: unknown,
  headers: Record<string, string> = {},
): { stdout: string; stderr: string } {
  const headerLines = [
    "HTTP/2.0 200 OK",
    ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`),
  ];
  return { stdout: `${headerLines.join("\r\n")}\r\n\r\n${JSON.stringify(body)}`, stderr: "" };
}

describe("GitLab change request upstream behavior", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("maps an empty merge request and recovers after an API failure", async () => {
    vi.useFakeTimers();
    const mrUrl = "https://gitlab.test/acme/repo/-/merge_requests/9";
    const endpoint = `projects/${encodeURIComponent("acme/repo")}/merge_requests/9`;
    let fail = false;
    const calls: string[][] = [];
    const runner: GlabCommandRunner = async (args) => {
      calls.push(args);
      const request = args.at(-1) ?? "";
      if (request === endpoint) {
        if (fail) throw new Error("offline GitLab");
        return httpJson({ iid: 9, state: "opened", sha: "head-9", web_url: mrUrl });
      }
      if (request.includes("/discussions")) return httpJson([], { "X-Next-Page": "" });
      return httpJson([]);
    };
    const service = createGitLabService({
      runner,
      resolveGlabPath: async () => "glab",
      watchPollMs: 60_000,
    });
    const snapshots: Array<{ state: string; checks: unknown[]; activity: unknown[] }> = [];
    const errors: unknown[] = [];
    try {
      service.changeRequests?.observe(mrUrl, {
        knownActivity: () => new Set<string>(),
        snapshot: async (snapshot) => {
          snapshots.push({
            state: snapshot.state,
            checks: snapshot.checks,
            activity: snapshot.activity,
          });
        },
        error: (error) => {
          errors.push(error);
        },
      });
      await vi.advanceTimersByTimeAsync(25);
      expect(snapshots).toEqual([{ state: "open", checks: [], activity: [] }]);
      expect(calls.some((args) => (args.at(-1) ?? "").includes("discussions"))).toBe(true);

      fail = true;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(errors).toHaveLength(1);
      expect(snapshots).toHaveLength(1);

      fail = false;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(snapshots).toEqual([
        { state: "open", checks: [], activity: [] },
        { state: "open", checks: [], activity: [] },
      ]);
    } finally {
      service.dispose?.();
    }
  });
});
