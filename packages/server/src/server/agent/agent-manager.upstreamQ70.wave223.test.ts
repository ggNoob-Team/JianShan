import { expect, test } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

test("deduplicates availability probes, caches the result, and invalidates it on client replacement", async () => {
  const gate = deferred<boolean>();
  let probeCount = 0;
  const firstClient = createTestAgentClient("codex");
  firstClient.isAvailable = async () => {
    probeCount += 1;
    return gate.promise;
  };
  const manager = new AgentManager({ clients: { codex: firstClient }, logger: createTestLogger() });

  const firstProbe = manager.getProviderAvailability("codex");
  const secondProbe = manager.getProviderAvailability("codex");
  expect(probeCount).toBe(1);
  gate.resolve(true);
  await expect(Promise.all([firstProbe, secondProbe])).resolves.toEqual([
    { provider: "codex", available: true, error: null },
    { provider: "codex", available: true, error: null },
  ]);

  await expect(manager.getProviderAvailability("codex")).resolves.toEqual({
    provider: "codex",
    available: true,
    error: null,
  });
  expect(probeCount).toBe(1);

  const replacement = createTestAgentClient("codex");
  replacement.isAvailable = async () => false;
  manager.registerClient("codex", replacement);
  await expect(manager.getProviderAvailability("codex")).resolves.toEqual({
    provider: "codex",
    available: false,
    error: null,
  });
  await manager.flush();
});
