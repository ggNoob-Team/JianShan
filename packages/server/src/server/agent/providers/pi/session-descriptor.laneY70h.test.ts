import { mkdir, utimes, writeFile } from "node:fs/promises";
import { createTempDir, removeTempDir } from "../../../../test-utils/temp-dir.js";
import path from "node:path";
import { afterEach, expect, test } from "vitest";

import { listPiImportableSessions, readPiImportSessionConfig } from "./session-descriptor.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeTempDir(root)));
});

async function writeJsonl(root: string, name: string, lines: string[]): Promise<string> {
  const directory = path.join(root, "sessions", "project");
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, name);
  await writeFile(file, `${lines.join("\n")}\n`, "utf8");
  return file;
}

test("Pi session descriptors skip malformed candidates and combine head and tail metadata", async () => {
  const root = await createTempDir("paseo-pi-descriptor-lane-y-", { cleanup: "manual" });
  roots.push(root);
  const cwd = path.join(root, "repo");
  const valid = await writeJsonl(root, "valid.jsonl", [
    JSON.stringify({
      type: "session",
      version: 3,
      id: "valid",
      timestamp: "2026-12-20T00:00:00Z",
      cwd,
    }),
    "not-json",
    JSON.stringify({
      type: "message",
      id: "user-1",
      timestamp: "2026-12-20T00:00:01Z",
      message: { role: "user", content: [{ type: "text", text: "  first   prompt  " }] },
    }),
    JSON.stringify({ type: "model_change", provider: "openai", modelId: "gpt-5.6" }),
    JSON.stringify({ type: "thinking_level_change", thinkingLevel: "high" }),
    JSON.stringify({ type: "session_info", name: "  Review session  " }),
    JSON.stringify({
      type: "message",
      id: "user-2",
      timestamp: "2026-12-20T00:00:02Z",
      message: { role: "user", content: " second prompt " },
    }),
  ]);
  const invalid = await writeJsonl(root, "invalid.jsonl", [
    JSON.stringify({ type: "message", message: { role: "user", content: "missing header" } }),
  ]);
  await utimes(valid, new Date("2026-12-20T00:00:03Z"), new Date("2026-12-20T00:00:03Z"));
  await utimes(invalid, new Date("2026-12-20T00:00:04Z"), new Date("2026-12-20T00:00:04Z"));

  const sessions = await listPiImportableSessions({
    sessionDir: path.join(root, "sessions"),
    limit: 10,
  });
  const [session] = sessions;

  expect(sessions).toHaveLength(1);
  expect(session).toMatchObject({
    providerHandleId: valid,
    cwd,
    title: "Review session",
    firstPromptPreview: "first prompt",
    lastPromptPreview: "second prompt",
  });
  expect(await readPiImportSessionConfig(valid)).toMatchObject({
    model: "openai/gpt-5.6",
    thinkingOptionId: "high",
  });
});

test("Pi session directory sources resolve relative and home-relative settings without touching the real home", async () => {
  const root = await createTempDir("paseo-pi-descriptor-paths-lane-y-", { cleanup: "manual" });
  roots.push(root);
  const cwd = path.join(root, "workspace");
  const configured = path.join(root, "configured-sessions");
  await mkdir(configured, { recursive: true });
  const file = await writeJsonl(configured, "configured.jsonl", [
    JSON.stringify({
      type: "session",
      version: 3,
      id: "configured",
      timestamp: "2026-12-21T00:00:00Z",
      cwd,
    }),
    JSON.stringify({ type: "message", message: { role: "user", content: "configured prompt" } }),
  ]);

  await writeFile(path.join(root, "settings.json"), JSON.stringify({ sessionDir: configured }));
  const fromSettings = await listPiImportableSessions({
    cwd,
    homeDir: path.join(root, "fake-home"),
    env: { PI_CODING_AGENT_DIR: root },
    sessionDir: "",
    limit: 1,
  });
  expect(fromSettings).toEqual([expect.objectContaining({ providerHandleId: file, cwd })]);

  const envRelative = path.join(root, "env-sessions");
  await mkdir(envRelative, { recursive: true });
  const envFile = await writeJsonl(envRelative, "env.jsonl", [
    JSON.stringify({
      type: "session",
      version: 3,
      id: "env",
      timestamp: "2026-12-22T00:00:00Z",
      cwd,
    }),
    JSON.stringify({ type: "message", message: { role: "user", content: "env prompt" } }),
  ]);
  const fromEnv = await listPiImportableSessions({
    cwd,
    env: { PI_CODING_AGENT_SESSION_DIR: "../env-sessions" },
    homeDir: path.join(root, "fake-home"),
    limit: 1,
  });
  expect(fromEnv).toEqual([expect.objectContaining({ providerHandleId: envFile, cwd })]);
});
