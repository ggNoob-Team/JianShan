import http from "node:http";
import { expect, test } from "vitest";
import { DEV_ASSETS_ENDPOINT, liveExpoEnv, rendererAssets, resourceKind } from "./dev-assets.mjs";
import { waitForMetro } from "./dev-runner-readiness.mjs";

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
    PASEO_WEB_PLATFORM: "electron",
    PASEO_SHARED_DEV_ASSETS: "1",
    EXPO_PUBLIC_PASEO_DEV_BUILD_LABEL: "New-Provider",
  });
  expect(env).not.toHaveProperty("CI");
  expect(env).not.toHaveProperty("PASEO_PASSWORD");
});
