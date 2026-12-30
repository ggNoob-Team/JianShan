import { describe, expect, it } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { OpenCodeAgentClient } from "./opencode-agent.js";
import {
  TestOpenCodeClient,
  TestOpenCodeHarness,
} from "./opencode/test-utils/test-opencode-harness.js";

describe("OpenCode agent failure cleanup", () => {
  it("releases the injected server when session creation returns an error", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.sessionCreateResponse = { error: { message: "session create failed" } };
    runtime.enqueueClient(openCode);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });

    await expect(
      client.createSession({ provider: "opencode", cwd: "/tmp/opencode-lane" }),
    ).rejects.toThrow("Failed to create OpenCode session");
    expect(runtime.acquisitions).toEqual([
      expect.objectContaining({ kind: "current", releaseCount: 1 }),
    ]);
  });

  it("releases catalog resources when the provider inventory is unavailable", async () => {
    const runtime = new TestOpenCodeHarness();
    const openCode = new TestOpenCodeClient();
    openCode.providerListResponse = { error: { message: "provider inventory failed" } };
    runtime.enqueueClient(openCode);
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });

    await expect(
      client.fetchCatalog({ scope: "workspace", cwd: "/tmp/opencode-lane", force: false }),
    ).rejects.toThrow("Failed to fetch OpenCode providers");
    expect(runtime.acquisitions).toEqual([
      expect.objectContaining({ kind: "current", releaseCount: 1 }),
    ]);
  });

  it("rejects an incomplete persisted handle before acquiring an SDK client", async () => {
    const runtime = new TestOpenCodeHarness();
    const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });

    await expect(
      client.resumeSession({ provider: "opencode", sessionId: "missing-cwd" }),
    ).rejects.toThrow("OpenCode resume requires the original working directory");
    expect(runtime.acquisitions).toEqual([]);
  });
});
