import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { PROVIDER_CAPABILITIES, type ProviderEvent } from "@getpaseo/plugin/server/provider";
import { createAntigravityProvider } from "../provider.js";

const directories: string[] = [];

async function launchFixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-antigravity-catalog-"));
  directories.push(directory);
  const executable = path.join(directory, "agy.cjs");
  const capture = path.join(directory, "requests.ndjson");
  await writeFile(
    executable,
    `
    const { createInterface } = require("node:readline");
    const fs = require("node:fs");
    const options = [
      { id: "model", name: "Model", category: "model", type: "select", currentValue: "gemini", options: [{ value: "gemini", name: "Gemini" }] },
      { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "default", options: [{ value: "default", name: "Default" }] },
      { id: "thought_level", name: "Thinking", category: "thought_level", type: "select", currentValue: "low", options: [{ value: "high", name: "High" }] }
    ];
    const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
    createInterface({ input: process.stdin }).on("line", (line) => {
      fs.appendFileSync(${JSON.stringify(capture)}, line + "\\n");
      const { id, method, params } = JSON.parse(line);
      if (method === "initialize") send({ id, result: { protocolVersion: 1 } });
      else if (method === "session/new" || method === "session/load") {
        const sessionId = method === "session/new" ? "session-1" : (params?.sessionId || "session-1");
        send({ id, result: { sessionId, configOptions: options } });
        send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "available_commands_update", availableCommands: [] } } });
      }
      else if (method === "session/set_config_option") {
        const option = options.find((item) => item.id === params.configId);
        if (option) option.currentValue = params.value;
        send({ id, result: { configOptions: options } });
      } else if (method === "session/close") send({ id, result: {} });
    });
  `,
  );
  return {
    directory,
    capture,
    launch: { command: process.execPath, args: [executable, "acp"], env: {} },
  };
}

function catalogEvent(
  events: readonly ProviderEvent[],
): Extract<ProviderEvent, { type: "catalog" }> | undefined {
  return events.find(
    (event): event is Extract<ProviderEvent, { type: "catalog" }> => event.type === "catalog",
  );
}

function sessionConfigEvent(events: readonly ProviderEvent[]) {
  return events.find((event) => event.type === "session.config");
}

function geminiSessionConfigEvent(events: readonly ProviderEvent[]) {
  return events.find((event) => event.type === "session.config" && event.config.model === "gemini");
}

async function configUpdates(
  capture: string,
): Promise<Array<[string | undefined, string | undefined]>> {
  const requests = (await readFile(capture, "utf8"))
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as { method: string; params?: { configId?: string; value?: string } },
    );
  return requests
    .filter((request) => request.method === "session/set_config_option")
    .map((request) => [request.params?.configId, request.params?.value]);
}

describe("Antigravity ACP catalog and transformer behavior", () => {
  it("discovers the catalog through ACP and applies legacy model-effort in order", async () => {
    const fixture = await launchFixture();
    const connection = await createAntigravityProvider().connect({
      launch: fixture.launch,
      versions: [1],
      capabilities: PROVIDER_CAPABILITIES,
    });
    const events: ProviderEvent[] = [];
    connection.onEvent((event) => events.push(event));
    try {
      await connection.send({
        type: "catalog",
        requestId: "catalog-1",
        cwd: fixture.directory,
      });
      await expect
        .poll(() => catalogEvent(events))
        .toMatchObject({
          type: "catalog",
        });
      const discoveredCatalog = catalogEvent(events);
      expect(discoveredCatalog).toMatchObject({
        type: "catalog",
        catalog: { models: expect.any(Array) },
      });
      if (discoveredCatalog === undefined) throw new Error("Expected catalog event");
      expect(discoveredCatalog.catalog.models.map((model) => model.id)).toContain("gemini");
      const thinkingOptions = discoveredCatalog.catalog.thinkingOptions;
      if (thinkingOptions === undefined) throw new Error("Expected Antigravity thinking options");
      expect(thinkingOptions.map((option) => option.id)).toContain("high");

      await connection.send({
        type: "session.open",
        requestId: "open-1",
        sessionId: "session-1",
        history: "skip",
        config: {
          cwd: fixture.directory,
          env: {},
          mcpServers: {},
          settings: {},
          persist: false,
        },
      });
      await expect
        .poll(() => sessionConfigEvent(events))
        .toMatchObject({
          type: "session.config",
        });

      await connection.send({
        type: "session.configure",
        requestId: "configure-1",
        sessionId: "session-1",
        changes: { model: "gemini-high" },
      });
      await expect
        .poll(() => geminiSessionConfigEvent(events))
        .toMatchObject({
          type: "session.config",
          config: { model: "gemini" },
        });
      await expect
        .poll(() => configUpdates(fixture.capture))
        .toEqual([
          ["model", "gemini"],
          ["thought_level", "high"],
        ]);
    } finally {
      await connection.close();
      await Promise.all(
        directories.splice(0).map((directory) => rm(directory, { recursive: true })),
      );
    }
  });
});

describe("Antigravity installation recovery", () => {
  it("reports missing installation through public status and inspect APIs", async () => {
    const provider = createAntigravityProvider();
    await expect(provider.status!({})).resolves.toMatchObject({
      available: false,
      diagnostic: expect.stringContaining("Install Antigravity 1.5.1"),
    });
    await expect(
      provider.installation?.inspect!({ signal: new AbortController().signal }),
    ).resolves.toEqual({
      status: "not_installed",
    });
  });

  it("keeps the public cache key stable for identical ACP launch inputs", async () => {
    const provider = createAntigravityProvider();
    const options = {
      scope: "global" as const,
      force: false,
      launch: { command: process.execPath, args: ["acp"], env: {} },
    };
    const first = await provider.getCatalogCacheKey!(options);
    const second = await provider.getCatalogCacheKey!(options);
    expect(first).toBe(second);
    expect(first).toEqual(expect.any(String));
  });
});
