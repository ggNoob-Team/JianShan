import { afterEach, describe, expect, test, vi } from "vitest";

import type { ForgeService } from "./forge-service.js";
import { createForgeResolver, parseRemoteHost } from "./forge-resolver.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("forge resolver stateful probing", () => {
  test("coalesces concurrent probes and retries a negative result after its TTL", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));

    let probes = 0;
    let discovered = false;
    const resolver = createForgeResolver({
      resolveRemoteUrl: async () => "git@git.acme.internal:team/repo.git",
      resolveSshHostname: async (host) => host,
      probeForge: async () => {
        probes += 1;
        return discovered ? "github" : null;
      },
    });

    const [first, second] = await Promise.all([
      resolver.resolve("/repo"),
      resolver.resolve("/repo"),
    ]);
    expect(first).toBeNull();
    expect(second).toBeNull();
    expect(probes).toBe(1);

    await expect(resolver.resolve("/repo")).resolves.toBeNull();
    expect(probes).toBe(1);

    discovered = true;
    vi.setSystemTime(new Date(60_001));
    await expect(resolver.resolve("/repo")).resolves.toMatchObject({
      forge: "github",
      host: "git.acme.internal",
    });
    expect(probes).toBe(2);
  });
});

function adapter() {
  async function unsupported(): Promise<never> {
    throw new Error("Unexpected forge operation");
  }
  return {
    listPullRequests: unsupported,
    listIssues: unsupported,
    getPullRequest: unsupported,
    getPullRequestHeadRef: unsupported,
    getPullRequestCheckoutTarget: unsupported,
    getCurrentPullRequestStatus: unsupported,
    getPullRequestTimeline: unsupported,
    getCheckDetails: unsupported,
    searchIssuesAndPrs: unsupported,
    createPullRequest: unsupported,
    mergePullRequest: unsupported,
    enablePullRequestAutoMerge: unsupported,
    disablePullRequestAutoMerge: unsupported,
    isAuthenticated: unsupported,
    invalidate: vi.fn(),
    dispose: vi.fn(),
  } satisfies ForgeService;
}

describe("offline forge routing and invalidation", () => {
  test("keeps an SSH alias separate from a literal web host, including failure expiry and adapter disposal", async () => {
    const web = adapter();
    const ssh = adapter();
    const createService = vi.fn((name: string) => {
      if (name === "github") return ssh;
      if (name === "gitea") return web;
      return null;
    });
    const resolveSshHostname = vi.fn(async () => "ssh.example.test");
    const probeForge = vi
      .fn<(host: string) => Promise<string | null>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce("gitea")
      .mockResolvedValueOnce("github");
    let time = 0;
    const resolver = createForgeResolver({
      resolveRemoteUrl: async () => null,
      createService,
      probeForge,
      resolveSshHostname,
      now: () => time,
    });
    const alias = "git@alias:group/repo.git";
    const literal = "https://alias/group/repo.git";
    expect(parseRemoteHost(alias)).toBe("alias");
    expect(resolver.resolveFromRemoteUrl(alias)).toBeNull();
    expect(await resolver.resolveFromRemoteUrlAsync(alias)).toBeNull();
    expect(resolver.resolveFromRemoteUrl(alias)).toBeNull();
    expect(await resolver.resolveFromRemoteUrlAsync(literal)).toEqual({
      forge: "gitea",
      host: "alias",
      service: web,
    });
    time = 60000;
    expect(resolver.resolveFromRemoteUrl(alias)).toEqual({
      forge: "gitea",
      host: "alias",
      service: web,
    });
    expect(await resolver.resolveFromRemoteUrlAsync(alias)).toEqual({
      forge: "github",
      host: "ssh.example.test",
      service: ssh,
    });
    expect(resolver.resolveFromRemoteUrl(alias)).toEqual({
      forge: "github",
      host: "ssh.example.test",
      service: ssh,
    });
    expect(resolver.resolveFromRemoteUrl(literal)).toEqual({
      forge: "gitea",
      host: "alias",
      service: web,
    });
    expect(probeForge.mock.calls).toEqual([["ssh.example.test"], ["alias"], ["ssh.example.test"]]);
    expect(resolver.getService("  GITHUB ")).toBe(ssh);
    expect(resolver.getService(" ")).toBeNull();
    expect(createService.mock.calls).toEqual([["gitea"], ["github"]]);
    resolver.invalidate("/virtual/one");
    resolver.dispose();
    for (const instance of [web, ssh]) {
      expect(instance.invalidate).toHaveBeenCalledExactlyOnceWith({ cwd: "/virtual/one" });
      expect(instance.dispose).toHaveBeenCalledTimes(1);
    }
  });

  test("a late failed origin lookup cannot evict a newer resolution for the same checkout", async () => {
    const service = adapter();
    let fail!: (reason: Error) => void;
    const stale = new Promise<string>((_resolve, reject) => {
      fail = reject;
    });
    const resolveRemoteUrl = vi
      .fn<(cwd: string) => Promise<string | null>>()
      .mockReturnValueOnce(stale)
      .mockResolvedValueOnce("git@personal:acme/project.git")
      .mockRejectedValueOnce(new Error("no repository"))
      .mockResolvedValueOnce(null);
    const probeForge = vi.fn(async () => null);
    const resolver = createForgeResolver({
      resolveRemoteUrl,
      resolveSshHostname: async () => "github.com",
      probeForge,
      createService: () => service,
    });
    const pending = resolver.resolve("/checkout");
    resolver.invalidate("/checkout");
    const fresh = await resolver.resolve("/checkout");
    expect(fresh).toEqual({ forge: "github", host: "github.com", service });
    const staleFailure = expect(pending).rejects.toThrow("stale lookup");
    fail(new Error("stale lookup"));
    await staleFailure;
    expect(await resolver.resolve("/checkout")).toEqual(fresh);
    expect(resolveRemoteUrl).toHaveBeenCalledTimes(2);
    expect(resolver.resolveFromRemoteUrl("ssh://git@personal/acme/other.git")).toEqual(fresh);
    expect(resolver.resolveFromRemoteUrl("https://personal/acme/other.git")).toBeNull();
    await expect(resolver.resolve("/other")).rejects.toThrow("no repository");
    expect(await resolver.resolve("/other")).toBeNull();
    expect(resolveRemoteUrl.mock.calls).toEqual([
      ["/checkout"],
      ["/checkout"],
      ["/other"],
      ["/other"],
    ]);
    expect(probeForge).not.toHaveBeenCalled();
  });

  test("coalesces concurrent direct and URL probes and declines unregistered or invalid hosts", async () => {
    const service = adapter();
    const probeForge = vi.fn(async (host: string) => {
      if (host === "custom.test") return "custom";
      if (host === "unknown.test") return "unknown";
      return null;
    });
    const createService = vi.fn((name: string) =>
      name === "custom" || name === "github" ? service : null,
    );
    const resolver = createForgeResolver({
      createService,
      probeForge,
      resolveSshHostname: async () => null,
      resolveRemoteUrl: async () => null,
    });
    expect(
      await Promise.all([
        resolver.resolveHost(" CUSTOM.TEST. "),
        resolver.resolveHost("custom.test"),
      ]),
    ).toEqual([
      { forge: "custom", host: "custom.test", service },
      { forge: "custom", host: "custom.test", service },
    ]);
    expect(await resolver.resolveFromRemoteUrlAsync("git@custom.test:org/repo.git")).toEqual({
      forge: "custom",
      host: "custom.test",
      service,
    });
    expect(await resolver.resolveHost("GITHUB.COM.")).toEqual({
      forge: "github",
      host: "github.com",
      service,
    });
    expect(await resolver.resolveHost("unknown.test")).toBeNull();
    expect(await resolver.resolveHost("missing.test")).toBeNull();
    expect(await resolver.resolveHost("  ")).toBeNull();
    expect(resolver.resolveFromRemoteUrl("not a remote")).toBeNull();
    expect(await resolver.resolveFromRemoteUrlAsync("not a remote")).toBeNull();
    expect(probeForge.mock.calls).toEqual([["custom.test"], ["unknown.test"], ["missing.test"]]);
    expect(createService.mock.calls).toEqual([["custom"], ["github"], ["unknown"]]);
  });
});
