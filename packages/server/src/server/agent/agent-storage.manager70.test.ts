import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { afterEach, describe, expect, test } from "vitest";
import { writeFile } from "node:fs/promises";
import path from "node:path";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentStorage, type StoredAgentRecord } from "./agent-storage.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => removeTempDir(directory)));
});

function record(overrides: Partial<StoredAgentRecord> = {}): StoredAgentRecord {
  return {
    id: "agent-storage-manager70",
    provider: "codex",
    cwd: "/workspace/project",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    labels: {},
    metadata: {},
    lastStatus: "closed",
    config: null,
    ...overrides,
  };
}

async function storageFixture(): Promise<{ storage: AgentStorage; directory: string }> {
  const directory = await createTempDir("agent-storage-manager70-");
  temporaryDirectories.push(directory);
  return { storage: new AgentStorage(directory, createTestLogger()), directory };
}

describe("agent storage recovery and owner indexing", () => {
  test("skips an invalid disk record while keeping valid records available", async () => {
    const { storage, directory } = await storageFixture();
    await storage.upsert(record({ id: "valid-agent" }));
    await storage.flush();
    const invalidPath = path.join(directory, "bad.json");
    await writeFile(invalidPath, "{not-json", "utf8");
    const reloaded = new AgentStorage(directory, createTestLogger());

    const records = await reloaded.listAll();

    expect(records.map((item) => item.id)).toEqual(["valid-agent"]);
  });

  test("keeps the newest daemon execution owner indexed and removes the index with its record", async () => {
    const { storage } = await storageFixture();
    const owner = { kind: "daemon" as const, daemonId: "daemon-1", executionId: "execution-1" };

    await storage.upsert(record({ id: "first-agent", owner }));
    await storage.upsert(record({ id: "second-agent", owner }));

    await expect(storage.findByDaemonExecution(owner)).resolves.toMatchObject({
      id: "second-agent",
    });
    await storage.remove("second-agent");
    await expect(storage.findByDaemonExecution(owner)).resolves.toBeNull();
  });

  test("does not resurrect a record after deletion has started", async () => {
    const { storage } = await storageFixture();
    const agent = record({ id: "deleted-agent" });

    const write = storage.upsert(agent);
    storage.beginDelete(agent.id);
    await write;
    await storage.remove(agent.id);

    await expect(storage.get(agent.id)).resolves.toBeNull();
    await expect(storage.listAll()).resolves.toEqual([]);
  });
});
