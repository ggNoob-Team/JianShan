import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import {
  generateStructuredAgentResponse,
  generateStructuredAgentResponseWithFallback,
  StructuredAgentResponseError,
} from "./agent-response-loop.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

async function createRoot(): Promise<string> {
  const root = await createTempDir("paseo-response-loop-laneq70g-");
  roots.push(root);
  return root;
}

function createManager(): AgentManager {
  return new AgentManager({
    clients: { codex: createTestAgentClient("codex") },
    logger: createTestLogger(),
  });
}

describe("structured response loop with a real offline manager", () => {
  test("runs through the manager and removes the temporary agent after success", async () => {
    const cwd = await createRoot();
    const manager = createManager();

    const result = await generateStructuredAgentResponse({
      manager,
      agentConfig: { provider: "codex", cwd },
      prompt: "Return schema-valid JSON",
      schema: z.object({ ok: z.boolean() }),
      persistSession: false,
      maxRetries: 1,
    });

    expect(result).toEqual({ ok: true });
    expect(manager.listAgents()).toEqual([]);
    await manager.flush();
  });

  test("preserves the structured validation error while cleaning up after retries", async () => {
    const cwd = await createRoot();
    const manager = createManager();

    await expect(
      generateStructuredAgentResponse({
        manager,
        agentConfig: { provider: "codex", cwd },
        prompt: "Return schema-valid JSON",
        schema: z.object({ count: z.number() }),
        persistSession: false,
        maxRetries: 1,
      }),
    ).rejects.toEqual(
      expect.objectContaining({
        name: "StructuredAgentResponseError",
        lastResponse: JSON.stringify({ ok: true }),
        validationErrors: ["count: Invalid input: expected number, received undefined"],
      } satisfies Partial<StructuredAgentResponseError>),
    );
    expect(manager.listAgents()).toEqual([]);
    await manager.flush();
  });

  test("skips an unavailable candidate before using the real manager for the next provider", async () => {
    const cwd = await createRoot();
    const manager = createManager();
    const progress: Array<{ type: string; provider: string; error?: string | null }> = [];

    const result = await generateStructuredAgentResponseWithFallback({
      manager,
      cwd,
      prompt: "Return schema-valid JSON",
      schema: z.object({ ok: z.boolean() }),
      providers: [{ provider: "missing-local" }, { provider: "codex" }],
      persistSession: false,
      onProgress: (event) => {
        progress.push({
          type: event.type,
          provider: event.provider,
          ...("error" in event ? { error: event.error } : {}),
        });
      },
    });

    expect(result).toEqual({ ok: true });
    expect(progress).toEqual([
      {
        type: "unavailable",
        provider: "missing-local",
        error: "No client registered for provider 'missing-local'",
      },
      { type: "attempt", provider: "codex" },
      { type: "succeeded", provider: "codex" },
    ]);
    expect(manager.listAgents()).toEqual([]);
    await manager.flush();
  });
});
