import { describe, expect, it } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import { V2Runtime } from "./opencode/v2/runtime.js";

describe("OpenCode v2 runtime lifecycle guards", () => {
  it("rejects new acquisitions after shutdown without starting a provider", async () => {
    const runtime = new V2Runtime({ logger: createTestLogger() });
    await runtime.shutdown();
    await expect(runtime.acquire()).rejects.toThrow("OpenCode runtime is closed");
    await runtime.shutdown();
  });

  it("honors an aborted acquisition signal before provider startup", async () => {
    const runtime = new V2Runtime({ logger: createTestLogger() });
    const controller = new AbortController();
    controller.abort(new Error("lane abort"));
    await expect(runtime.acquire({ signal: controller.signal })).rejects.toThrow("lane abort");
    await runtime.shutdown();
  });
});
