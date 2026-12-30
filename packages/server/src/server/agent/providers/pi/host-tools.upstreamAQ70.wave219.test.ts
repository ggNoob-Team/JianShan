import { afterEach, describe, expect, test, vi } from "vitest";

import { loadPiExtensionBridge } from "./test-utils/extension-bridge.js";

const originalFetch = globalThis.fetch;

function rejectOnAbort(signal: AbortSignal, reject: (reason?: unknown) => void): void {
  const onAbort = () => reject(new Error("request canceled"));
  signal.addEventListener("abort", onAbort, { once: true });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("Pi host tools upstream AQ70 Wave219", () => {
  test("registers direct/deferred tools and restores reachability after session_start", async () => {
    const bridge = await loadPiExtensionBridge({
      baseUrl: "http://127.0.0.1:40123",
      token: "memory-token",
      namespace: { name: "paseo", description: "host tools" },
      tools: [
        {
          name: "speak",
          label: "Speak",
          description: "Speak",
          parameters: { type: "object", properties: {} },
          outputSchema: {},
          exposure: "direct",
        },
        {
          name: "list_hosts",
          label: "List hosts",
          description: "List hosts",
          parameters: { type: "object", properties: {} },
          outputSchema: {},
          exposure: "deferred",
        },
      ],
    });

    expect(bridge.registeredTools.map((tool) => tool.name)).toEqual(["speak", "list_hosts"]);
    expect(bridge.getActiveTools()).toEqual(["read", "bash", "edit", "write", "speak"]);
    await bridge.emit("session_start");
    expect(bridge.getActiveTools()).toEqual([
      "read",
      "bash",
      "edit",
      "write",
      "speak",
      "list_hosts",
    ]);
    expect(bridge.setActiveCalls).toEqual([
      ["read", "bash", "edit", "write", "speak", "list_hosts"],
    ]);

    const sections = { existing: "keep" } as Record<string, string>;
    await bridge.emit("before_agent_start", { systemPromptOptions: { sections } });
    expect(sections).toEqual({ existing: "keep" });
  });

  test("executes a public tool through a memory fetch boundary and formats bridge failures", async () => {
    const received: Array<{ url: string; body: unknown; authorization: string | null }> = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      received.push({
        url: String(input),
        body,
        authorization: new Headers(init?.headers).get("Authorization"),
      });
      return new Response(
        JSON.stringify({
          content: [{ type: "text", text: "hosts=1" }],
          structuredContent: { hosts: [{ id: "host-1" }] },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const extension = await loadPiExtensionBridge({
      baseUrl: "http://127.0.0.1:40124",
      token: "memory-token",
      namespace: { name: "paseo", description: "host tools" },
      tools: [
        {
          name: "list_hosts",
          label: "List hosts",
          description: "List hosts",
          parameters: { type: "object", properties: {} },
          outputSchema: {},
          exposure: "deferred",
        },
      ],
    });
    const registered = extension.registeredTools[0];
    if (!registered) throw new Error("list_hosts was not registered");

    const result = await registered.execute("call-1", { includeOffline: true });
    expect(result).toMatchObject({
      content: [{ type: "text", text: "hosts=1" }],
      structuredContent: { hosts: [{ id: "host-1" }] },
      details: { server: "paseo", tool: "list_hosts" },
    });
    expect(received).toEqual([
      {
        url: "http://127.0.0.1:40124/tools/list_hosts",
        body: { includeOffline: true },
        authorization: "Bearer memory-token",
      },
    ]);

    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: "Invalid input",
            issues: [{ path: ["hostId"], message: "Required" }],
          }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          },
        ),
    );
    await expect(registered.execute("call-2", {})).rejects.toThrow(
      "Invalid input: hostId: Required",
    );
  });

  test("propagates cancellation through the memory fetch boundary and recovers on retry", async () => {
    globalThis.fetch = vi.fn(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          if (!init?.signal) {
            reject(new Error("missing request signal"));
            return;
          }
          rejectOnAbort(init.signal, reject);
        }),
    );
    const extension = await loadPiExtensionBridge({
      baseUrl: "http://127.0.0.1:40125",
      token: "memory-token",
      namespace: { name: "paseo", description: "host tools" },
      tools: [
        {
          name: "list_hosts",
          label: "List hosts",
          description: "List hosts",
          parameters: { type: "object", properties: {} },
          outputSchema: {},
          exposure: "deferred",
        },
      ],
    });
    const registered = extension.registeredTools[0];
    if (!registered) throw new Error("list_hosts was not registered");
    const controller = new AbortController();
    const canceled = registered.execute("call-cancel", {}, controller.signal);
    controller.abort(new Error("user canceled"));
    await expect(canceled).rejects.toThrow("request canceled");

    globalThis.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ content: [{ type: "text", text: "recovered" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    await expect(registered.execute("call-retry", {})).resolves.toMatchObject({
      content: [{ type: "text", text: "recovered" }],
    } satisfies Partial<Awaited<ReturnType<typeof registered.execute>>>);
  });
});
