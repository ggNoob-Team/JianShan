import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import { collectStaticImportGraph } from "../../../scripts/test-support/static-import-graph.mts";
import { DEV_ASSETS_ENDPOINT } from "../scripts/dev-assets.mjs";
import { runDesktopStartup } from "./desktop-startup";
import { configureDevHome } from "./features/dev-home.js";
import {
  DEV_ASSETS,
  devBuildBadge,
  devOrigin,
  devRendererUrl,
  isDevResource,
  parseDevProfile,
  resolveDevRenderer,
} from "./features/dev-profile.js";

const desktopSrcDir = path.dirname(fileURLToPath(import.meta.url));

describe("desktop startup", () => {
  it("runs CLI passthrough before GUI login-shell env inheritance", async () => {
    const calls: string[] = [];
    await runDesktopStartup({
      hasPendingGuiLaunchRequest: false,
      runCliPassthroughIfRequested: vi.fn(async () => {
        calls.push("cli");
        return true;
      }),
      inheritLoginShellEnv: vi.fn(() => calls.push("env")),
      bootstrapGui: vi.fn(async () => {
        calls.push("gui");
      }),
    });

    expect(calls).toEqual(["cli"]);
  });

  it("keeps login-shell env inheritance on normal GUI startup", async () => {
    const calls: string[] = [];
    await runDesktopStartup({
      hasPendingGuiLaunchRequest: false,
      runCliPassthroughIfRequested: vi.fn(async () => {
        calls.push("cli");
        return false;
      }),
      inheritLoginShellEnv: vi.fn(() => calls.push("env")),
      bootstrapGui: vi.fn(async () => {
        calls.push("gui");
      }),
    });

    expect(calls).toEqual(["cli", "env", "gui"]);
  });

  it("does not route open-project launches through CLI passthrough", async () => {
    const runCliPassthroughIfRequested = vi.fn(async () => true);
    const calls: string[] = [];

    await runDesktopStartup({
      hasPendingGuiLaunchRequest: true,
      runCliPassthroughIfRequested,
      inheritLoginShellEnv: vi.fn(() => calls.push("env")),
      bootstrapGui: vi.fn(async () => {
        calls.push("gui");
      }),
    });

    expect(runCliPassthroughIfRequested).not.toHaveBeenCalled();
    expect(calls).toEqual(["env", "gui"]);
  });

  it("main entry does not statically pull heavy updater, tunnel, protocol, or zod graphs", async () => {
    const repoRoot = path.resolve(desktopSrcDir, "../../..");
    const result = await build({
      absWorkingDir: repoRoot,
      entryPoints: { main: path.join(desktopSrcDir, "main.ts") },
      outdir: path.join(desktopSrcDir, "../.tmp-startup-boundary"),
      bundle: true,
      splitting: true,
      format: "esm",
      platform: "node",
      target: "node22",
      conditions: ["source"],
      write: false,
      metafile: true,
      external: ["electron", "bufferutil", "utf-8-validate"],
      logLevel: "silent",
    });
    const entryOutputKey = Object.keys(result.metafile.outputs).find((key) =>
      key.replaceAll("\\", "/").endsWith("/main.js"),
    );
    if (!entryOutputKey) throw new Error("main.js output missing");
    const graph = collectStaticImportGraph(result.metafile, entryOutputKey);
    const forbidden = [...graph.inputs, ...graph.externals]
      .map((entry) => entry.replaceAll("\\", "/"))
      .filter((input) =>
        /(?:^zod(?:\/|$)|node_modules\/zod\/|node_modules\/electron-updater\/|persisted-config\.[jt]s$|packages\/server\/(?:dist|src)\/server\/daemon-instance\.[jt]s$|daemon-control\.[jt]s$|@getpaseo\/server\/daemon-control|packages\/client\/|@getpaseo\/client\/|packages\/protocol\/.*\/messages\.[jt]s$|tunnel-transport\.[jt]s$)/.test(
          input,
        ),
      );
    expect(forbidden).toEqual([]);
  }, 30_000);
});

describe("packaged Dev renderer", () => {
  it("isolates the GUI and CLI from inherited production endpoints without overwriting settings", () => {
    const root = mkdtempSync(path.join(tmpdir(), "dev-home-"));
    const env: NodeJS.ProcessEnv = {
      PASEO_HOME: "/stable",
      PASEO_HOST: "localhost:6767",
      PASEO_LISTEN: "localhost:6767",
    };
    try {
      const home = path.join(root, ".qiandaolake-dev");
      configureDevHome(root, env);
      expect(env).toEqual({ PASEO_HOME: home });
      const config = path.join(home, "config.json");
      expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({
        version: 1,
        daemon: { listen: `unix://${home}/daemon.sock`, relay: { enabled: false } },
      });
      writeFileSync(config, '{"version":1,"daemon":{"listen":"127.0.0.1:18442"}}');
      configureDevHome(root, env);
      expect(JSON.parse(readFileSync(config, "utf8")).daemon.listen).toBe("127.0.0.1:18442");
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  const pairing = {
    ip: "192.0.2.10",
    port: 18443,
    certificateSha256: "a".repeat(64),
    accessToken: "b".repeat(64),
  };

  it("connects to hardcoded 1.14.71.109 static assets by default without a pairing file", () => {
    expect(DEV_ASSETS).toEqual(DEV_ASSETS_ENDPOINT);
    expect(devBuildBadge("0.14.8-DEV002")).toBe("DEV002");
    expect(devBuildBadge("0.14.8")).toBe("DEV");
    const live = resolveDevRenderer(undefined)!;
    expect(live.ip).toBe("1.14.71.109");
    expect(devRendererUrl(live, "/settings")).toBe("https://1.14.71.109:18454/settings");
    expect(live.certificateSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(live).not.toHaveProperty("accessToken");
    expect(isDevResource(live, "https://1.14.71.109:18454/packages/app/index.ts.bundle")).toBe(
      true,
    );
    expect(isDevResource(live, "wss://1.14.71.109:18454/hot")).toBe(true);
    expect(isDevResource(live, "wss://1.14.71.109:18454/message")).toBe(false);
    expect(isDevResource(live, "https://1.14.71.109:6767/")).toBe(false);
    expect(resolveDevRenderer("bundled")).toBeNull();
    expect(resolveDevRenderer(JSON.stringify(pairing))).toEqual(pairing);
    expect(() => resolveDevRenderer(JSON.stringify(live))).toThrow();
  });

  it("pairs only a literal IPv4 endpoint and preserves routes on that origin", () => {
    const profile = parseDevProfile(JSON.stringify(pairing));
    expect(devOrigin(profile)).toBe("https://192.0.2.10:18443");
    expect(devRendererUrl(profile, "/h/1?x=y")).toBe("https://192.0.2.10:18443/h/1?x=y");
    for (const override of [
      { ip: "dev.example.com" },
      { ip: "127.0.0.1@evil.com" },
      { port: 0 },
      { port: 65536 },
      { certificateSha256: "" },
      { accessToken: "invalid" },
      { extra: true },
    ]) {
      expect(() => parseDevProfile(JSON.stringify({ ...pairing, ...override }))).toThrow();
    }
    expect(() => devRendererUrl(profile, "//untrusted.example")).toThrow();
  });

  it("restricts Dev requests to HTTPS static assets and the exact WSS /hot socket", () => {
    expect(isDevResource(pairing, "https://192.0.2.10:18443/index.bundle?dev=true")).toBe(true);
    expect(isDevResource(pairing, "wss://192.0.2.10:18443/hot")).toBe(true);
    for (const url of [
      "https://192.0.2.100:18443",
      "http://192.0.2.10:18443",
      "https://192.0.2.10:8443",
      "ws://192.0.2.10:18443/hot",
      "wss://192.0.2.10:18443/ws",
      "https://192.0.2.10:18443@evil.com",
      "paseo://app/",
    ]) {
      expect(isDevResource(pairing, url)).toBe(false);
    }
  });
});
