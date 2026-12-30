import { join } from "node:path";
import { expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { openDaemonDatabase } from "../../../database/index.js";
import { AgentTimeline, type TimelineScope } from "../index.js";
import { timelineSchema, SqliteTimelineBackend } from "./sqlite-backend.js";

const scope: TimelineScope = { agentId: "sqlite-upstream-q70" };

function user(text: string, messageId = text) {
  return { item: { type: "user_message" as const, text, messageId } };
}

function assistant(text: string) {
  return { item: { type: "assistant_message" as const, text } };
}

async function openDatabase(home: string) {
  return openDaemonDatabase({
    path: join(home, "timeline.db"),
    modules: [timelineSchema],
    logger: createTestLogger(),
  });
}

test("writes a batch and serves ordered after and before pages from SQLite", async () => {
  const home = await createTempDir("sqlite-timeline-upstream-q70-", { cleanup: "manual" });
  const database = await openDatabase(home);
  try {
    const timeline = new AgentTimeline(new SqliteTimelineBackend(database));
    await timeline.create(scope, { epoch: "sqlite" });
    const result = await timeline.append(scope, [
      user("one"),
      assistant("ONE"),
      user("two"),
      assistant("TWO"),
    ]);

    expect(result.commits.map((commit) => commit.row.seq)).toEqual([1, 2, 3, 4]);
    const after = await timeline.fetch(scope, {
      direction: "after",
      cursor: { epoch: "sqlite", seq: 0 },
      limit: 2,
    });
    expect({
      direction: after.direction,
      startSeq: after.startSeq,
      endSeq: after.endSeq,
      hasNewer: after.hasNewer,
      rows: after.rows.map((row) => row.item),
    }).toEqual({
      direction: "after",
      startSeq: 1,
      endSeq: 2,
      hasNewer: true,
      rows: [
        { type: "user_message", text: "one", messageId: "one" },
        { type: "assistant_message", text: "ONE" },
      ],
    });
    const before = await timeline.fetch(scope, {
      direction: "before",
      cursor: { epoch: "sqlite", seq: 5 },
      limit: 2,
    });
    expect({
      direction: before.direction,
      startSeq: before.startSeq,
      endSeq: before.endSeq,
      hasOlder: before.hasOlder,
      rows: before.rows.map((row) => row.item),
    }).toEqual({
      direction: "before",
      startSeq: 3,
      endSeq: 4,
      hasOlder: true,
      rows: [
        { type: "user_message", text: "two", messageId: "two" },
        { type: "assistant_message", text: "TWO" },
      ],
    });
  } finally {
    database.close();
    await removeTempDir(home);
  }
});

test("reopens the same SQLite file with its epoch, sequence head, and rows intact", async () => {
  const home = await createTempDir("sqlite-timeline-upstream-q70-reopen-", { cleanup: "manual" });
  const database = await openDatabase(home);
  const dbPath = join(home, "timeline.db");
  try {
    const timeline = new AgentTimeline(new SqliteTimelineBackend(database));
    await timeline.create(scope, { epoch: "persisted" });
    await timeline.append(scope, [user("persisted prompt"), assistant("persisted answer")]);
    database.close();

    const reopened = await openDaemonDatabase({
      path: dbPath,
      modules: [timelineSchema],
      logger: createTestLogger(),
    });
    try {
      const timelineAfterRestart = new AgentTimeline(new SqliteTimelineBackend(reopened));
      expect(await timelineAfterRestart.describe(scope)).toMatchObject({
        epoch: "persisted",
        size: 2,
      });
      expect((await timelineAfterRestart.readRows(scope)).map((row) => row.item)).toEqual([
        { type: "user_message", text: "persisted prompt", messageId: "persisted prompt" },
        { type: "assistant_message", text: "persisted answer" },
      ]);
    } finally {
      reopened.close();
    }
  } finally {
    await removeTempDir(home);
  }
});

test("folds duplicate tool lifecycle updates into one durable projected row", async () => {
  const home = await createTempDir("sqlite-timeline-upstream-q70-fold-", { cleanup: "manual" });
  const database = await openDatabase(home);
  try {
    const timeline = new AgentTimeline(new SqliteTimelineBackend(database));
    await timeline.create(scope, { epoch: "sqlite" });
    await timeline.append(scope, [
      {
        item: {
          type: "tool_call",
          callId: "call-1",
          name: "shell",
          status: "running",
          error: null,
          detail: { type: "unknown", input: { command: "pwd" }, output: null },
        },
      },
      {
        item: {
          type: "tool_call",
          callId: "call-1",
          name: "shell",
          status: "completed",
          error: null,
          detail: { type: "shell", command: "pwd", output: "/tmp", exitCode: 0 },
        },
      },
    ]);

    const rows = await timeline.readRows(scope);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.item).toEqual({
      type: "tool_call",
      callId: "call-1",
      name: "shell",
      status: "completed",
      error: null,
      detail: { type: "shell", command: "pwd", output: "/tmp", exitCode: 0 },
    });
  } finally {
    database.close();
    await removeTempDir(home);
  }
});

test("rejects an unknown scope without poisoning a later valid transaction", async () => {
  const home = await createTempDir("sqlite-timeline-upstream-q70-error-", { cleanup: "manual" });
  const database = await openDatabase(home);
  try {
    const timeline = new AgentTimeline(new SqliteTimelineBackend(database));
    await timeline.create(scope, { epoch: "sqlite" });
    const missing: TimelineScope = { agentId: "missing-scope" };
    await expect(timeline.append(missing, [user("invalid")])).rejects.toThrow();
    const valid = await timeline.append(scope, [user("after failure")]);

    expect(valid.commits[0]?.row.seq).toBe(1);
    expect((await timeline.readRows(scope)).map((row) => row.item)).toEqual([
      { type: "user_message", text: "after failure", messageId: "after failure" },
    ]);
  } finally {
    database.close();
    await removeTempDir(home);
  }
});

test("keeps root and child scopes isolated in one SQLite database", async () => {
  const home = await createTempDir("sqlite-timeline-upstream-q70-scopes-", { cleanup: "manual" });
  const database = await openDatabase(home);
  const child = { agentId: scope.agentId, subagentId: "child-1" };
  try {
    const timeline = new AgentTimeline(new SqliteTimelineBackend(database));
    await timeline.create(scope, { epoch: "root" });
    await timeline.create(child, { epoch: "child" });
    await timeline.append(scope, [user("root row")]);
    await timeline.append(child, [user("child row")]);

    expect((await timeline.readRows(scope)).map((row) => row.item)).toEqual([
      { type: "user_message", text: "root row", messageId: "root row" },
    ]);
    expect((await timeline.readRows(child)).map((row) => row.item)).toEqual([
      { type: "user_message", text: "child row", messageId: "child row" },
    ]);
    timeline.delete(child);
    expect(await timeline.describe(child)).toBeNull();
    expect(await timeline.describe(scope)).toMatchObject({ epoch: "root", size: 1 });
  } finally {
    database.close();
    await removeTempDir(home);
  }
});
