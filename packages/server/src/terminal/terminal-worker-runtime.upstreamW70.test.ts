import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import {
  prepareTerminalWorkerRuntime,
  pruneTerminalWorkerRuntimes,
  TerminalWorkerRuntimeError,
} from "./terminal-worker-runtime.js";
import { terminalWorkerDirectory, writeTerminalWorkerRecord } from "./terminal-worker-record.js";

function writeFixtureTree(root: string): { bundleDirectory: string; nodePtyDirectory: string } {
  const bundleDirectory = path.join(root, "bundle");
  const nodePtyDirectory = path.join(root, "node-pty");
  mkdirSync(path.join(bundleDirectory, "shell-integration"), { recursive: true });
  mkdirSync(path.join(nodePtyDirectory, "lib"), { recursive: true });
  mkdirSync(path.join(nodePtyDirectory, "prebuilds", `${process.platform}-${process.arch}`), {
    recursive: true,
  });
  writeFileSync(path.join(bundleDirectory, "terminal-worker.mjs"), "worker-v1");
  writeFileSync(path.join(bundleDirectory, "shell-integration", "paseo.sh"), "hook-v1");
  writeFileSync(path.join(nodePtyDirectory, "package.json"), '{"name":"node-pty"}');
  writeFileSync(path.join(nodePtyDirectory, "lib", "index.js"), "module.exports = {};");
  writeFileSync(
    path.join(nodePtyDirectory, "prebuilds", `${process.platform}-${process.arch}`, "pty.node"),
    "native-placeholder",
  );
  return { bundleDirectory, nodePtyDirectory };
}

describe("terminal worker runtime upstream lifecycle", () => {
  it("copies an isolated runtime once and reuses the completed copy", () => {
    const root = createTempDirSync("terminal-runtime-upstream-");
    const fixture = writeFixtureTree(root);
    const first = prepareTerminalWorkerRuntime({
      paseoHome: path.join(root, "home"),
      paseoVersion: "0.22.4",
      ...fixture,
    });
    const second = prepareTerminalWorkerRuntime({
      paseoHome: path.join(root, "home"),
      paseoVersion: "0.22.4",
      ...fixture,
    });

    expect(first).toEqual(second);
    expect(first.runtime).toMatch(/^0\.22\.4-[0-9a-f]{12}$/);
    expect(first.scriptPath).toContain("terminal-worker");
  });

  it("prunes stale and interrupted copies while preserving the runtime named by a live record", async () => {
    const root = createTempDirSync("terminal-runtime-prune-");
    const fixture = writeFixtureTree(root);
    const home = path.join(root, "home");
    const entry = prepareTerminalWorkerRuntime({
      paseoHome: home,
      paseoVersion: "0.22.4",
      ...fixture,
    });
    if (!entry.runtime) throw new Error("expected a copied runtime");
    const runtimeRoot = terminalWorkerDirectory(home);
    const stale = path.join(runtimeRoot, "0.22.3-stale");
    mkdirSync(stale, { recursive: true });
    writeFileSync(path.join(stale, "paseo-terminal-worker-runtime.json"), "stale");
    mkdirSync(path.join(runtimeRoot, ".tmp-interrupted"), { recursive: true });
    writeTerminalWorkerRecord(home, {
      recordId: "11111111-1111-4111-8111-111111111111",
      pid: 911,
      bootId: null,
      createdAt: new Date().toISOString(),
      protocolVersion: 5,
      paseoVersion: "0.22.4",
      socketPath: path.join(root, "socket"),
      secret: "secret",
      runtime: entry.runtime,
      terminals: [],
    });

    const result = await pruneTerminalWorkerRuntimes(home);
    expect(result.failed).toEqual([]);
    expect(result.removed).toEqual([path.join(runtimeRoot, ".tmp-interrupted"), stale]);
    expect(entry.scriptPath).toContain(entry.runtime);
  });

  it("fails before publishing a runtime when node-pty has no native build", () => {
    const root = createTempDirSync("terminal-runtime-unavailable-");
    const fixture = writeFixtureTree(root);
    const nativeDirectory = path.join(
      fixture.nodePtyDirectory,
      "prebuilds",
      `${process.platform}-${process.arch}`,
    );
    removeTempDirSync(nativeDirectory);

    expect(() =>
      prepareTerminalWorkerRuntime({
        paseoHome: path.join(root, "home"),
        paseoVersion: "0.22.4",
        ...fixture,
      }),
    ).toThrow(TerminalWorkerRuntimeError);
  });
});
