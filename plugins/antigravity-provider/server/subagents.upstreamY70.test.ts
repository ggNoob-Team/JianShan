import { appendFile, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type {
  AcpSessionObserverContext,
  AcpSessionObserverEvent,
} from "@getpaseo/plugin/server/acp";
import { createAntigravitySubagentObserver } from "./subagents.js";
import { invokeSubagentRecords, writeTranscript } from "./test/transcript-fixtures.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function observerContext(
  appDataDir: string,
  events: AcpSessionObserverEvent[],
  history: "replay" | "skip",
): AcpSessionObserverContext {
  return {
    sessionId: "parent-session",
    nativeSessionId: "parent-native",
    cwd: "/workspace/antigravity",
    history,
    launch: { command: "agy", args: ["acp", "--app-data-dir", appDataDir], env: {} },
    emit: (event) => events.push(event),
  };
}

test("Antigravity replay opens a child, replays its timeline, settles it, and cleans on close", async () => {
  const appDataDir = await mkdtemp(path.join("/tmp", "paseo-antigravity-subagents-"));
  directories.push(appDataDir);
  await writeTranscript(appDataDir, "parent-native", invokeSubagentRecords(0, "child-1"));
  await writeTranscript(appDataDir, "child-1", [
    {
      step_index: 0,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-29T01:00:00Z",
      thinking: "Inspecting",
    },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      created_at: "2026-12-29T01:00:01Z",
      content: "Finished",
    },
  ]);
  const events: AcpSessionObserverEvent[] = [];
  const observer = createAntigravitySubagentObserver(observerContext(appDataDir, events, "replay"));
  if (!observer) throw new Error("expected observer");

  await observer.onReady?.();
  expect(events).toContainEqual(
    expect.objectContaining({ type: "session.opened", sessionId: "child-1" }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({ type: "timeline.item", sessionId: "child-1" }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({ type: "session.turn", sessionId: "child-1", state: "completed" }),
  );

  await observer.onClose?.();
  const before = events.length;
  observer.onTurnEnd?.({ turnId: "late", state: "failed" });
  expect(events).toHaveLength(before);
});

test("Antigravity replay tolerates malformed history and closes without publishing an orphan", async () => {
  const appDataDir = await mkdtemp(path.join("/tmp", "paseo-antigravity-subagents-error-"));
  directories.push(appDataDir);
  const parentTranscript = await writeTranscript(appDataDir, "parent-native", [
    {
      step_index: 0,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      tool_calls: [{ name: "invoke_subagent", args: "not-json" }],
    },
    { step_index: 1, type: "ERROR_MESSAGE", status: "ERROR", error: "parent failed" },
  ]);
  await appendFile(parentTranscript, "malformed transcript line\n", "utf8");
  const events: AcpSessionObserverEvent[] = [];
  const observer = createAntigravitySubagentObserver(observerContext(appDataDir, events, "replay"));
  if (!observer) throw new Error("expected observer");

  await expect(observer.onReady?.()).resolves.toBeUndefined();
  expect(
    events.some((event) => event.type === "session.opened" && event.sessionId === "not-json"),
  ).toBe(false);
  await expect(observer.onClose?.()).resolves.toBeUndefined();
});

test("Antigravity replay merges nested descendants under their declared parent sessions", async () => {
  const appDataDir = await mkdtemp(path.join("/tmp", "paseo-antigravity-subagents-nested-"));
  directories.push(appDataDir);
  await writeTranscript(appDataDir, "parent-native", invokeSubagentRecords(0, "child-1"));
  await writeTranscript(appDataDir, "child-1", invokeSubagentRecords(0, "child-2"));
  await writeTranscript(appDataDir, "child-2", [
    { step_index: 0, type: "PLANNER_RESPONSE", status: "DONE", content: "Nested complete" },
  ]);
  const events: AcpSessionObserverEvent[] = [];
  const observer = createAntigravitySubagentObserver(observerContext(appDataDir, events, "replay"));
  if (!observer) throw new Error("expected observer");

  await observer.onReady?.();
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "session.opened",
      sessionId: "child-1",
      parentSessionId: "parent-session",
    }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "session.opened",
      sessionId: "child-2",
      parentSessionId: "child-1",
    }),
  );
  await observer.onClose?.();
});

test("Antigravity replay publishes a failed child turn and closes its pending lifecycle", async () => {
  const appDataDir = await mkdtemp(path.join("/tmp", "paseo-antigravity-subagents-failed-"));
  directories.push(appDataDir);
  await writeTranscript(appDataDir, "parent-native", invokeSubagentRecords(0, "child-failed"));
  await writeTranscript(appDataDir, "child-failed", [
    {
      step_index: 0,
      type: "ERROR_MESSAGE",
      status: "ERROR",
      error: { message: "fixture child failure" },
    },
    { step_index: 1, type: "PLANNER_RESPONSE", status: "ERROR", error: "fixture child failure" },
  ]);
  const events: AcpSessionObserverEvent[] = [];
  const observer = createAntigravitySubagentObserver(observerContext(appDataDir, events, "replay"));
  if (!observer) throw new Error("expected observer");

  await observer.onReady?.();
  expect(events).toContainEqual(
    expect.objectContaining({ type: "session.turn", sessionId: "child-failed", state: "failed" }),
  );
  await observer.onClose?.();
});

test("Antigravity kill history closes a child and does not leave a late timeline owner", async () => {
  const appDataDir = await mkdtemp(path.join("/tmp", "paseo-antigravity-subagents-kill-"));
  directories.push(appDataDir);
  const rootRecords = [
    ...invokeSubagentRecords(0, "child-killed"),
    {
      step_index: 2,
      type: "PLANNER_RESPONSE",
      status: "DONE",
      tool_calls: [
        { name: "manage_subagents", args: { Action: "kill", ConversationIds: ["child-killed"] } },
      ],
    },
    { step_index: 3, type: "GENERIC", status: "DONE", content: "Killed" },
  ];
  directories.push(appDataDir);
  await writeTranscript(appDataDir, "parent-native", rootRecords);
  await writeTranscript(appDataDir, "child-killed", [
    { step_index: 0, type: "PLANNER_RESPONSE", status: "DONE", content: "Before kill" },
  ]);
  const events: AcpSessionObserverEvent[] = [];
  const observer = createAntigravitySubagentObserver(observerContext(appDataDir, events, "replay"));
  if (!observer) throw new Error("expected observer");

  await observer.onReady?.();
  expect(events).toContainEqual(
    expect.objectContaining({ type: "session.closed", sessionId: "child-killed" }),
  );
  await observer.onClose?.();
});

test("Antigravity failed ACP invocation emits failure without claiming a transcript child", async () => {
  const appDataDir = await mkdtemp(path.join("/tmp", "paseo-antigravity-subagents-invoke-error-"));
  directories.push(appDataDir);
  const events: AcpSessionObserverEvent[] = [];
  const observer = createAntigravitySubagentObserver(observerContext(appDataDir, events, "skip"));
  if (!observer) throw new Error("expected observer");

  observer.onToolCall?.({
    id: "invoke-failed",
    name: "invoke_subagent",
    title: "Invoke subagent",
    status: "failed",
    input: { Role: "worker", Prompt: "Will fail" },
    output: { message: "rejected" },
    locations: [],
  });
  observer.onTurnEnd?.({ turnId: "turn-failed", state: "failed" });
  await observer.onClose?.();
  expect(events.filter((event) => event.type === "session.opened")).toEqual([]);
});
