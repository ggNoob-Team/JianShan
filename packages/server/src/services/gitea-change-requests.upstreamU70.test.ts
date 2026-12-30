import { afterEach, describe, expect, test, vi } from "vitest";
import { createGiteaService, type TeaCommandRunner } from "./gitea-service.js";

function teaHttp(
  body: unknown,
  headers: Record<string, string> = {},
): { stdout: string; stderr: string } {
  const headerLines = [
    "HTTP/1.1 200 OK",
    ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`),
  ];
  return { stdout: `${headerLines.join("\r\n")}\r\n\r\n${JSON.stringify(body)}`, stderr: "" };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Gitea change request upstream behavior", () => {
  test("maps an open PR and collects paged comments from an offline Tea API", async () => {
    vi.useFakeTimers();
    const calls: string[][] = [];
    const runner: TeaCommandRunner = async (args) => {
      calls.push(args);
      if (args[0] === "login") {
        return {
          stdout: JSON.stringify([{ name: "offline", url: "https://gitea.test" }]),
          stderr: "",
        };
      }
      const endpoint = args.at(-1) ?? "";
      if (endpoint.endsWith("/pulls/7")) {
        return teaHttp({
          number: 7,
          state: "open",
          html_url: "https://gitea.test/acme/repo/pulls/7",
          head: { sha: "head-7" },
        });
      }
      if (endpoint.includes("/commits/head-7/status")) return teaHttp({ statuses: [] });
      if (endpoint.includes("/actions/tasks")) return teaHttp({ workflow_runs: [] });
      if (endpoint.includes("/issues/7/comments?page=1")) {
        return teaHttp([{ id: 1, type: "comment", html_url: "https://gitea.test/comment/1" }], {
          "X-Total-Count": "2",
        });
      }
      if (endpoint.includes("/issues/7/comments?page=2")) {
        return teaHttp([{ id: 2, type: "comment", html_url: "https://gitea.test/comment/2" }], {
          "X-Total-Count": "2",
        });
      }
      if (endpoint.includes("/pulls/7/reviews")) return teaHttp([]);
      return teaHttp([]);
    };
    const service = createGiteaService({
      runner,
      resolveTeaPath: async () => "tea",
      watchPollMs: 60_000,
    });
    const snapshots: unknown[] = [];
    try {
      service.changeRequests?.observe("https://gitea.test/acme/repo/pulls/7", {
        knownActivity: () => new Set<string>(),
        snapshot: async (snapshot) => {
          snapshots.push(snapshot);
        },
        error: (error) => {
          throw error;
        },
      });
      await vi.advanceTimersByTimeAsync(25);
      expect(snapshots).toEqual([
        {
          state: "open",
          headSha: "head-7",
          checksState: "neutral",
          checks: [],
          reviewDecision: null,
          activity: [
            { id: "comment:1", kind: "comment", url: "https://gitea.test/comment/1" },
            { id: "comment:2", kind: "comment", url: "https://gitea.test/comment/2" },
          ],
        },
      ]);
      expect(calls.some((args) => (args.at(-1) ?? "").includes("comments?page=2"))).toBe(true);
    } finally {
      service.dispose?.();
    }
  });
});
