import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile, symlink } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const repoRoot = join(import.meta.dirname, "..");

async function unusedListen() {
  const probe = createServer();
  await new Promise((resolve, reject) =>
    probe.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  assert.ok(port > 1024 && (port < 6767 || port > 6771));
  return `127.0.0.1:${port}`;
}

const packs = process.env.PASEO_TEST_PACKS;
for (const scenario of ["fresh", "upgrade", "deferred"]) {
  test(`GitHub npm daemon ${scenario}`, { skip: !packs }, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "qdl-npm-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const legacy = join(root, ".paseo");
    const current = join(root, ".qiandaolake");
    const prefix = join(root, "prefix");
    const listen = await unusedListen();
    const config = {
      version: 1,
      daemon: { listen, relay: { enabled: false } },
      features: {
        dictation: { enabled: false },
        voiceMode: { enabled: false },
        webUi: { enabled: false },
      },
    };
    if (scenario === "upgrade") {
      await mkdir(legacy);
      await writeFile(join(legacy, "config.json"), JSON.stringify(config));
      await writeFile(join(legacy, "server-id"), "srv_upgradeTest1\n");
      await writeFile(join(legacy, "local-credential"), "expired");
    }
    // Give every Node process in the fixture the same isolated OS profile.
    const preload = join(root, "profile.cjs");
    await writeFile(
      preload,
      `require("node:os").homedir = () => __dirname; require("node:module").syncBuiltinESMExports();`,
    );
    const env = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith("PASEO_")),
      ),
      NODE_OPTIONS: `--require="${preload}"`,
      XDG_CONFIG_HOME: join(root, ".config"),
      PASEO_AUTOSTART_DISABLED: "1",
      PASEO_ADMIN_LISTEN: await unusedListen(),
      ...(scenario === "upgrade" ? { PASEO_HOME: legacy } : {}),
    };
    const tarballs = (await readFile(join(packs, "publish-manifest.txt"), "utf8"))
      .trim()
      .split("\n");
    const installFlags = scenario === "deferred" ? ["--ignore-scripts"] : [];
    execFileSync(
      "npm",
      [
        "install",
        "-g",
        "--prefix",
        prefix,
        "--no-audit",
        "--no-fund",
        "--prefer-offline",
        ...installFlags,
        ...tarballs,
      ],
      { env, cwd: root, stdio: "inherit" },
    );
    const cli = (...args) =>
      JSON.parse(
        execFileSync(join(prefix, "bin", "paseo"), ["daemon", ...args, "--json"], {
          env,
          cwd: root,
          encoding: "utf8",
          timeout: 60000,
          stdio: "pipe",
        }),
      );
    const configFile = join(current, "config.json");
    assert.equal(existsSync(join(current, "local-credential")), false);
    assert.equal(existsSync(join(current, "paseo.pid")), false);
    if (scenario === "deferred") {
      // An isolated custom home lets the packaged binary stand in for the
      // pre-upgrade daemon without touching a real user's supervisor.
      const original = join(root, "original");
      await mkdir(original);
      await writeFile(join(original, "config.json"), JSON.stringify(config));
      await symlink(original, legacy);
      const old = cli("start", "--home", original);
      try {
        assert.equal(cli("status", "--home", legacy).pid, old.pid);
        assert.throws(() => cli("start"), /Legacy daemon/);
        assert.equal(existsSync(current), false);
      } finally {
        cli("stop", "--home", legacy);
      }
    } else if (scenario === "upgrade") {
      const installed = JSON.parse(await readFile(configFile, "utf8"));
      assert.deepEqual(installed, config);
      assert.equal(await readFile(join(legacy, "local-credential"), "utf8"), "expired");
    } else {
      const installed = JSON.parse(await readFile(configFile, "utf8"));
      assert.equal(installed.daemon.relay.enabled, true);
      assert.equal(existsSync(legacy), false);
      await writeFile(configFile, JSON.stringify(config));
    }
    const selectors = scenario === "upgrade" ? ["--home", legacy] : [];
    try {
      const started = cli("start", ...selectors, "--timeout", "40");
      assert.equal(started.home, current);
      assert.equal(started.listen, listen);
      const status = cli("status");
      assert.equal(status.connectedDaemon, "reachable");
      assert.equal(status.home, current);
      assert.equal(status.listen, listen);
      if (scenario === "upgrade") assert.equal(status.serverId, "srv_upgradeTest1");
      const health = await fetch(`http://${listen}/api/health`, {
        signal: AbortSignal.timeout(5000),
      });
      assert.equal((await health.json()).status, "ok");
    } finally {
      if (existsSync(join(current, "paseo.pid"))) cli("stop", "--home", current);
    }
  });
}

function assertNoDirectWorkerLaunch(label, command) {
  for (const workerEntrypoint of [
    "src/server/index.ts",
    "dist/server/server/index.js",
    "src/server/daemon-worker.ts",
    "dist/server/server/daemon-worker.js",
  ]) {
    assert.ok(
      !command.includes(workerEntrypoint),
      `${label} must not launch ${workerEntrypoint} directly: ${command}`,
    );
  }
}

function assertNoSpawnedWorkerEntrypoint(label, source) {
  assertNoDirectWorkerLaunch(label, source);
  assert.doesNotMatch(
    source,
    /spawn\([^)]*["'`][^"'`]*\.\.\/index\.ts["'`]/s,
    `${label} must not spawn ../index.ts directly`,
  );
}

test("every executable daemon entrypoint enters the supervisor", async () => {
  const [
    serverPackageSource,
    appIsolatedHostDaemon,
    serverConnectionOfferE2e,
    desktopRuntimePaths,
    nixPackage,
    nixModule,
  ] = await Promise.all([
    readFile(join(repoRoot, "packages/server/package.json"), "utf8"),
    readFile(join(repoRoot, "packages/app/e2e/support/helpers/isolated-host-daemon.ts"), "utf8"),
    readFile(
      join(repoRoot, "packages/server/src/server/daemon-e2e/connection-offer.e2e.test.ts"),
      "utf8",
    ),
    readFile(join(repoRoot, "packages/desktop/src/daemon/runtime-paths.ts"), "utf8"),
    readFile(join(repoRoot, "nix/package.nix"), "utf8"),
    readFile(join(repoRoot, "nix/module.nix"), "utf8"),
  ]);

  const serverPackage = JSON.parse(serverPackageSource);
  const startScript = serverPackage.scripts?.start ?? "";
  const devScript = serverPackage.scripts?.dev ?? "";
  const devTsxScript = serverPackage.scripts?.["dev:tsx"] ?? "";

  assert.match(startScript, /dist\/scripts\/supervisor-entrypoint\.js/);
  assertNoDirectWorkerLaunch("server start script", startScript);
  assert.match(devScript, /scripts\/dev-runner\.ts/);
  assertNoDirectWorkerLaunch("server dev script", devScript);
  assert.match(devTsxScript, /scripts\/dev-runner\.ts/);
  assertNoDirectWorkerLaunch("server dev:tsx script", devTsxScript);

  assert.match(
    appIsolatedHostDaemon,
    /spawnTsx\("scripts\/supervisor-entrypoint\.ts", \["--dev"\]/,
  );
  assertNoSpawnedWorkerEntrypoint("app e2e isolated host daemon", appIsolatedHostDaemon);

  assert.match(serverConnectionOfferE2e, /scripts\/supervisor-entrypoint\.ts/);
  assertNoSpawnedWorkerEntrypoint("server daemon e2e process launch", serverConnectionOfferE2e);

  assert.match(desktopRuntimePaths, /"dist", "scripts", "supervisor-entrypoint\.js"/);
  assert.match(desktopRuntimePaths, /"scripts", "supervisor-entrypoint\.ts"/);
  assertNoDirectWorkerLaunch("desktop runtime paths", desktopRuntimePaths);

  assert.match(nixPackage, /dist\/scripts\/supervisor-entrypoint\.js/);
  assertNoDirectWorkerLaunch("Nix package wrapper", nixPackage);
  assert.match(nixPackage, /--set PASEO_NODE_ENV production/);
  assert.doesNotMatch(nixPackage, /--set(-default)?\s+NODE_ENV\b/);
  assert.doesNotMatch(nixModule, /\bNODE_ENV\b\s*=/);
  assert.doesNotMatch(nixModule, /\bPASEO_NODE_ENV\b/);
});
