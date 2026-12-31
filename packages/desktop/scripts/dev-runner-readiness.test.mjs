import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import http from "node:http";
import { expect, test } from "vitest";
import { DEV_ASSETS_ENDPOINT, liveExpoEnv, rendererAssets, resourceKind } from "./dev-assets.mjs";
import { waitForMetro } from "./dev-runner-readiness.mjs";

async function withClient(server, run) {
  const client = new Client({ name: "test", version: "1.0.0" });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  try {
    await client.connect(local);
    await run(client);
  } finally {
    await client.close();
  }
}

async function startMetroStatusServer(responses) {
  let lastResponse = null;
  let nextResponse = 0;
  const server = http.createServer((request, response) => {
    const reply = responses[Math.min(nextResponse++, responses.length - 1)];
    lastResponse = { path: request.url, ...reply };
    response.writeHead(reply.status);
    response.end(reply.body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    lastResponse: () => lastResponse,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("Metro readiness rejects an unrelated listener before accepting the packager status", async () => {
  const metro = await startMetroStatusServer([
    { status: 503, body: "packager-status:running" },
    { status: 200, body: "unrelated HTTP server" },
    { status: 200, body: "packager-status:running" },
  ]);
  try {
    await waitForMetro(metro.url, 2_000);
    expect(metro.lastResponse()).toEqual({
      path: "/status",
      status: 200,
      body: "packager-status:running",
    });
  } finally {
    await metro.close();
  }
});

test("Dev static-asset server exposes only read-only documents, bundles, and extracted assets", () => {
  const host = `${DEV_ASSETS_ENDPOINT.ip}:${DEV_ASSETS_ENDPOINT.port}`;
  const bundle = "/packages/app/index.ts.bundle?platform=web&dev=true&lazy=false";
  const assets = rendererAssets('const icon = { uri: "/assets/fonts/GeistMono.ttf" };');

  expect(assets.has("/assets/fonts/GeistMono.ttf")).toBe(true);
  expect(resourceKind({ method: "GET", url: "/", headers: { host } }, bundle, assets)).toBe(
    "document",
  );
  expect(
    resourceKind(
      {
        method: "GET",
        url: "/settings/hosts/srv_1/new-provider",
        headers: { host, "sec-fetch-dest": "document" },
      },
      bundle,
      assets,
    ),
  ).toBe("document");
  expect(resourceKind({ method: "GET", url: bundle, headers: { host } }, bundle, assets)).toBe(
    "bundle",
  );
  expect(
    resourceKind(
      { method: "GET", url: "/assets/fonts/GeistMono.ttf", headers: { host } },
      bundle,
      assets,
    ),
  ).toBe("asset");
  expect(
    resourceKind({ method: "POST", url: "/logs", headers: { host } }, bundle, assets),
  ).toBeNull();
  expect(
    resourceKind(
      { method: "GET", url: "/packages/app/index.map", headers: { host } },
      bundle,
      assets,
    ),
  ).toBeNull();

  const env = liveExpoEnv({ CI: "1", PASEO_PASSWORD: "secret", PATH: "/usr/bin" }, "New-Provider");
  expect(env).toMatchObject({
    NODE_ENV: "development",
    PASEO_WEB_PLATFORM: "shared",
    PASEO_SHARED_DEV_ASSETS: "1",
    EXPO_PUBLIC_PASEO_DEV_BUILD_LABEL: "New-Provider",
  });
  expect(env).not.toHaveProperty("CI");
  expect(env).not.toHaveProperty("PASEO_PASSWORD");
});

test("project release MCP uses the approval socket and rejects unsupported inputs", async () => {
  const { createReleaseServer } = await import("../../../mcp/release/server.mjs");
  const { localServer } = await import("../../../scripts/release-console/transport.mjs");
  const { agentRequest } = await import("../../../scripts/release-console/requests.mjs");
  const dir = await mkdtemp(join(tmpdir(), "qdl-mcp-"));
  const endpoint = join(dir, "release.sock");
  const drafts = [];
  const batch = "cb1efc39-c3c6-4741-9c18-0c20f387873d";
  const db = {
    history: () => [
      { batch, tag: "v1.2.3", target: "harmony", state: "failure" },
      { batch, tag: "v1.2.3", target: "apk", state: "unknown" },
      { batch, tag: "v1.2.3", target: "web", state: "success" },
    ],
    drafts: () => drafts,
    propose(input) {
      drafts.push(input);
      return { state: "approval" };
    },
  };
  const socket = localServer((op, args) => agentRequest(db, op, args));
  try {
    await new Promise((resolve, reject) => socket.once("error", reject).listen(endpoint, resolve));
    await withClient(createReleaseServer(endpoint), async (client) => {
      const tools = (await client.listTools()).tools;
      expect(tools.map((t) => t.name).sort()).toEqual([
        "release_check",
        "release_create",
        "release_list",
        "release_logs",
        "release_retry",
        "release_status",
      ]);
      const proposal = { tag: "v1.2.3", selected: ["harmony"] };
      for (const args of [
        { ...proposal, confirm: proposal.tag },
        { ...proposal, selected: ["harmony", "harmony"] },
        { ...proposal, selected: ["docker"] },
      ]) {
        expect((await client.callTool({ name: "release_create", arguments: args })).isError).toBe(
          true,
        );
      }
      expect(drafts).toEqual([]);
      const result = await client.callTool({ name: "release_create", arguments: proposal });
      expect(result.structuredContent.state).toBe("approval");
      expect(
        (await client.callTool({ name: "release_list", arguments: {} })).structuredContent.drafts,
      ).toEqual([proposal]);
      const retry = await client.callTool({ name: "release_retry", arguments: { batch } });
      expect(retry.structuredContent.state).toBe("approval");
      expect(drafts).toEqual([proposal, proposal]);
    });
  } finally {
    socket.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Dev MCP is checkout-scoped and refuses arbitrary commands, paths and release targets", async () => {
  const { createDevServer } = await import("../../../mcp/dev/server.mjs");
  await withClient(createDevServer(), async (client) => {
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name).sort()).toEqual([
      "dev_artifacts",
      "dev_build",
      "dev_build_status",
      "dev_check",
      "dev_hot_check",
    ]);
    const info = await client.callTool({ name: "dev_check", arguments: {} });
    expect(info.structuredContent.harmony.bundleName).toBe("sh.qiandao.app.dev");
    expect(info.structuredContent.gateway).toBe(
      `https://${DEV_ASSETS_ENDPOINT.ip}:${DEV_ASSETS_ENDPOINT.port}`,
    );
    for (const args of [
      { target: "harmony", command: "publish" },
      { target: "macos", buildTag: "../DEV010" },
      { target: "harmony", buildTag: "DEV010" },
      { target: "release" },
    ]) {
      expect((await client.callTool({ name: "dev_build", arguments: args })).isError).toBe(true);
    }
    expect(
      (await client.callTool({ name: "dev_hot_check", arguments: { url: "https://example.test" } }))
        .isError,
    ).toBe(true);
    expect(
      (await client.callTool({ name: "dev_build_status", arguments: { id: "../../etc" } })).isError,
    ).toBe(true);
  });
});
