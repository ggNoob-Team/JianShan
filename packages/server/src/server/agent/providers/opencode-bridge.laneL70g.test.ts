import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { PaseoToolCatalog, PaseoToolDefinition, PaseoToolResult } from "../tools/types.js";
import { OpenCodeBridge } from "./opencode/bridge.js";

interface BridgeOptions {
  baseUrl: string;
  token: string;
  pluginUrl: string;
}

function toolCatalog(): PaseoToolCatalog {
  const tool: PaseoToolDefinition = {
    name: "read_note",
    description: "Read a note",
    title: "Read note",
    group: "plugin",
    scope: "agent",
    permission: "workspace.read",
    inputSchema: z.object({ path: z.string() }),
    handler: async (input): Promise<PaseoToolResult> => ({
      content: [{ type: "text", text: JSON.stringify(input) }],
      structuredContent: { input },
    }),
  };
  const tools = new Map<string, PaseoToolDefinition>([[tool.name, tool]]);
  return {
    tools,
    getTool: (name) => tools.get(name),
    executeTool: async (name, input) => {
      const selected = tools.get(name);
      if (!selected) throw new Error(`Unknown tool: ${name}`);
      return selected.handler(input, {});
    },
  };
}

function readBridgeOptions(bridge: OpenCodeBridge): BridgeOptions {
  const decorated = bridge.decorateServerEnv({});
  const parsed: unknown = JSON.parse(decorated.OPENCODE_CONFIG_CONTENT ?? "{}");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("bridge config missing");
  const plugin = Reflect.get(parsed, "plugin");
  if (!Array.isArray(plugin) || plugin.length === 0) throw new Error("bridge plugin missing");
  const entry = plugin.at(-1);
  if (!Array.isArray(entry) || typeof entry[0] !== "string")
    throw new Error("bridge plugin entry missing");
  const options = entry[1];
  if (!options || typeof options !== "object") throw new Error("bridge options missing");
  const baseUrl = Reflect.get(options, "baseUrl");
  const token = Reflect.get(options, "token");
  if (typeof baseUrl !== "string" || typeof token !== "string")
    throw new Error("bridge credentials missing");
  return { baseUrl, token, pluginUrl: entry[0] };
}

async function jsonRequest(
  url: string,
  token: string,
  init?: RequestInit,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...init?.headers },
  });
  const body: unknown = await response.json();
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new Error("bridge response must be an object");
  const record: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) record[key] = value;
  return { status: response.status, body: record };
}

describe("OpenCode bridge offline HTTP behavior", () => {
  it("serves manifest, session context, tool execution, and authorization failures", async () => {
    const home = await createTempDir("paseo-opencode-bridge-", { cleanup: "manual" });
    const bridge = new OpenCodeBridge({ paseoHome: home, logger: createTestLogger() });
    try {
      const catalog = toolCatalog();
      expect(() => bridge.decorateServerEnv({})).toThrow("plugin is not materialized");
      await bridge.start();
      const decorated = bridge.decorateServerEnv({
        OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugin: ["old.mjs"] }),
      });
      const config: unknown = JSON.parse(decorated.OPENCODE_CONFIG_CONTENT ?? "{}");
      if (!config || typeof config !== "object" || Array.isArray(config))
        throw new Error("decorated config missing");
      const plugins = Reflect.get(config, "plugin");
      if (!Array.isArray(plugins) || plugins.length !== 2) throw new Error("plugin list missing");
      expect(plugins[0]).toBe("old.mjs");
      const bridgeOptions = readBridgeOptions(bridge);
      expect(new URL(bridgeOptions.pluginUrl).protocol).toBe("file:");

      const unbind = bridge.bindSession({
        sessionId: "session/1",
        env: { TEST_ENV: "value" },
        tools: catalog,
      });
      const context = await jsonRequest(
        `${bridgeOptions.baseUrl}/_internal/opencode/sessions/${encodeURIComponent("session/1")}/context?tools=1`,
        bridgeOptions.token,
      );
      expect(context).toEqual({
        status: 200,
        body: { env: { TEST_ENV: "value" }, mcpTools: [], tools: ["read_note"] },
      });
      const executed = await jsonRequest(
        `${bridgeOptions.baseUrl}/_internal/opencode/sessions/session%2F1/tools/read_note`,
        bridgeOptions.token,
        { method: "POST", body: JSON.stringify({ path: "note.md" }) },
      );
      expect(executed.status).toBe(200);
      expect(executed.body).toMatchObject({ structuredContent: { input: { path: "note.md" } } });
      unbind();
      const missing = await jsonRequest(
        `${bridgeOptions.baseUrl}/_internal/opencode/sessions/session%2F1/context`,
        bridgeOptions.token,
      );
      expect(missing.status).toBe(404);
    } finally {
      await bridge.close();
      await removeTempDir(home);
    }
  });
});
