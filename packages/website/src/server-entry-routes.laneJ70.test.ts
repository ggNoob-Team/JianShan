import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => undefined }));

vi.mock("~/plugins/published", () => ({
  handlePluginRegistryRequest: async () => null,
}));

vi.mock("~/latest-release", () => ({
  getLatestAndroidVersion: async () => "0.1.107",
}));

import server from "~/server-entry";

class TestSpan implements Span {
  get isTraced(): boolean {
    return false;
  }

  setAttribute(_key: string, _value?: boolean | number | string): void {}

  end(): void {}
}

function executionContext(): ExecutionContext {
  const tracing: Tracing = {
    enterSpan<T, A extends unknown[]>(
      _name: string,
      callback: (span: Span, ...args: A) => T,
      ...args: A
    ): T {
      return callback(new TestSpan(), ...args);
    },
    startActiveSpan<T, A extends unknown[]>(
      _name: string,
      callback: (span: Span, ...args: A) => T,
      ...args: A
    ): T {
      return callback(new TestSpan(), ...args);
    },
    Span: TestSpan,
  };
  return {
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
    props: {},
    tracing,
  };
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  return server.fetch(new Request(`https://paseo.sh${path}`, init), {}, executionContext());
}

describe("website server entry offline routes", () => {
  it("serves localized llms.txt as cacheable Markdown with visible translated sections", async () => {
    const response = await request("/zh-CN/llms.txt");
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=300");
    expect(body).toContain("## 文档");
    expect(body).toContain("## 支持的 Agent");
    expect(body).toContain("/zh-CN/docs");
  });

  it("serves existing and missing raw docs without invoking the online SSR handler", async () => {
    const existing = await request("/docs/cli.md");
    const missing = await request("/docs/does-not-exist.md");

    expect(existing.status).toBe(200);
    expect(existing.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(await existing.text()).toContain("paseo run");
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("Not found");
  });

  it("redirects retired localized paths and formats the offline Android version endpoint", async () => {
    const retired = await request("/zh-CN/cloud");
    const android = await request("/android-version.txt");

    expect(retired.status).toBe(301);
    expect(retired.headers.get("location")).toBe("https://paseo.sh/zh-CN/hub");
    expect(android.status).toBe(200);
    expect(android.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await android.text()).toBe("1107\n");
  });
});
