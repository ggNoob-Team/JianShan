import { describe, expect, it, vi } from "vitest";
import type { ExternalProtocolStorage } from "@getpaseo/protocol/external-protocol-policy";
import { createMobileExternalProtocolRuntime } from "./mobile-policy";

function memoryStorage(
  initial: readonly string[] = [],
): ExternalProtocolStorage & { data: string[] } {
  const store = { data: [...initial] };
  return {
    data: store.data,
    async load() {
      return [...store.data];
    },
    async save(protocols) {
      store.data = [...protocols];
      this.data = store.data;
    },
  };
}

describe("mobile external protocol policy upstream AO70 Wave247", () => {
  it("blocks internal and unsafe schemes and prompts only for a custom scheme", async () => {
    const runtime = createMobileExternalProtocolRuntime(memoryStorage());
    expect(await runtime.policy.authorize("paseo://h/synthetic")).toBe(false);
    expect(await runtime.policy.authorize("intent://synthetic")).toBe(false);
    const pending = runtime.policy.authorize("obsidian://open/synthetic");
    await vi.waitFor(() => expect(runtime.prompts.getPending()).not.toBeNull());
    expect(runtime.prompts.getPending()?.protocol).toBe("obsidian:");
    runtime.prompts.answer(runtime.prompts.getPending()!.id, { allowed: true, alwaysAllow: false });
    expect(await pending).toBe(true);
  });

  it("cancels the prior prompt when a newer request arrives and resolves the latest", async () => {
    const runtime = createMobileExternalProtocolRuntime(memoryStorage());
    const first = runtime.prompts.ask({ protocol: "first-app:", url: "first-app://open" });
    expect(runtime.prompts.getPending()?.url).toBe("first-app://open");
    const second = runtime.prompts.ask({ protocol: "second-app:", url: "second-app://open" });
    expect(await first).toEqual({ allowed: false, alwaysAllow: false });
    expect(runtime.prompts.getPending()?.url).toBe("second-app://open");
    runtime.prompts.answer(runtime.prompts.getPending()!.id, { allowed: true, alwaysAllow: false });
    expect(await second).toEqual({ allowed: true, alwaysAllow: false });
  });
});
