import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { createTempDir, removeTempDir } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { openDaemonDatabase, type DaemonDatabase } from "../../../database/index.js";
import { type TimelineEntry, type TimelineScope } from "../index.js";
import { SqliteTimelineBackend, timelineSchema } from "./sqlite-backend.js";

const databases: DaemonDatabase[] = [];
const homes: string[] = [];

function user(text: string, messageId = text): TimelineEntry {
  return { item: { type: "user_message", text, messageId } };
}

function assistant(text: string): TimelineEntry {
  return { item: { type: "assistant_message", text } };
}

async function openDatabase(home: string): Promise<DaemonDatabase> {
  const database = openDaemonDatabase({
    path: join(home, "timeline.db"),
    modules: [timelineSchema],
    logger: createTestLogger(),
  });
  databases.push(database);
  return database;
}

function closeDatabase(database: DaemonDatabase): void {
  const index = databases.indexOf(database);
  if (index !== -1) databases.splice(index, 1);
  database.close();
}

afterEach(async () => {
  for (const database of databases.splice(0).toReversed()) database.close();
  for (const home of homes.splice(0).toReversed()) await removeTempDir(home);
});

describe("SQLite timeline backend epoch and recovery paths", () => {
  test("resets an old cursor after replacing a scope with a new epoch", async () => {
    const home = await createTempDir("sqlite-timeline-upstream-as-wave192-epoch-", {
      cleanup: "manual",
    });
    homes.push(home);
    const database = await openDatabase(home);
    const backend = new SqliteTimelineBackend(database);
    const scope: TimelineScope = { agentId: "epoch-switch-agent" };

    backend.create(scope, { epoch: "epoch-before" });
    backend.append(scope, [user("old prompt"), assistant("old answer")]);
    const originalPage = backend.fetch(scope, {
      direction: "after",
      cursor: { epoch: "epoch-before", seq: 0 },
    });
    expect({
      epoch: originalPage.epoch,
      reset: originalPage.reset,
      staleCursor: originalPage.staleCursor,
      rows: originalPage.rows.map((row) => row.item),
    }).toEqual({
      epoch: "epoch-before",
      reset: false,
      staleCursor: false,
      rows: [
        { type: "user_message", text: "old prompt", messageId: "old prompt" },
        { type: "assistant_message", text: "old answer" },
      ],
    });

    backend.create(scope, { epoch: "epoch-after", entries: [user("replacement prompt")] });
    const stalePage = backend.fetch(scope, {
      direction: "after",
      cursor: { epoch: "epoch-before", seq: 2 },
      limit: 10,
    });

    expect({
      epoch: stalePage.epoch,
      direction: stalePage.direction,
      reset: stalePage.reset,
      staleCursor: stalePage.staleCursor,
      gap: stalePage.gap,
      window: stalePage.window,
      startSeq: stalePage.startSeq,
      endSeq: stalePage.endSeq,
      rows: stalePage.rows.map((row) => row.item),
      retirements: stalePage.retirements,
      retirementCount: stalePage.retirementCount,
      activeSegmentStartSeq: stalePage.activeSegmentStartSeq,
    }).toEqual({
      epoch: "epoch-after",
      direction: "after",
      reset: true,
      staleCursor: true,
      gap: false,
      window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
      startSeq: 1,
      endSeq: 1,
      rows: [{ type: "user_message", text: "replacement prompt", messageId: "replacement prompt" }],
      retirements: [],
      retirementCount: 0,
      activeSegmentStartSeq: 0,
    });
  });

  test("keeps root and child pagination independent while returning root retirements", async () => {
    const home = await createTempDir("sqlite-timeline-upstream-as-wave192-pages-", {
      cleanup: "manual",
    });
    homes.push(home);
    const database = await openDatabase(home);
    const backend = new SqliteTimelineBackend(database);
    const root: TimelineScope = { agentId: "hierarchy-agent" };
    const child: TimelineScope = { agentId: "hierarchy-agent", subagentId: "provider-child" };

    backend.create(root, { epoch: "root-epoch" });
    backend.create(child, { epoch: "child-epoch" });
    backend.append(root, [
      user("root one"),
      assistant("root answer one"),
      user("root two"),
      assistant("root answer two"),
    ]);
    backend.append(child, [user("child one"), assistant("child answer")]);

    const retirement = backend.retire(root, {
      retireFromSeq: 3,
      selectChildren: () => ["provider-child"],
    });

    expect(retirement.retirement).toEqual({ seq: 5, retireFromSeq: 3 });
    expect(retirement.retiredRows.map((row) => row.item)).toEqual([
      { type: "user_message", text: "root two", messageId: "root two" },
      { type: "assistant_message", text: "root answer two" },
    ]);
    expect(retirement.retiredChildIds).toEqual(["provider-child"]);
    expect(backend.child(child)).toEqual({
      subagentId: "provider-child",
      descriptor: null,
      retired: true,
    });

    const rootPage = backend.fetch(root, {
      direction: "after",
      cursor: { epoch: "root-epoch", seq: 0 },
      limit: 0,
    });
    expect({
      epoch: rootPage.epoch,
      window: rootPage.window,
      rows: rootPage.rows.map((row) => row.item),
      retirements: rootPage.retirements,
      retirementCount: rootPage.retirementCount,
    }).toEqual({
      epoch: "root-epoch",
      window: { minSeq: 1, maxSeq: 5, nextSeq: 6 },
      rows: [
        { type: "user_message", text: "root one", messageId: "root one" },
        { type: "assistant_message", text: "root answer one" },
      ],
      retirements: [{ seq: 5, retireFromSeq: 3 }],
      retirementCount: 1,
    });

    const childPage = backend.fetch(child, {
      direction: "before",
      cursor: { epoch: "child-epoch", seq: 3 },
      limit: 1,
    });
    expect({
      epoch: childPage.epoch,
      rows: childPage.rows.map((row) => row.item),
      retirements: childPage.retirements,
      retirementCount: childPage.retirementCount,
    }).toEqual({
      epoch: "child-epoch",
      rows: [{ type: "assistant_message", text: "child answer" }],
      retirements: [],
      retirementCount: 0,
    });
  });

  test("rolls back a failed retirement and accepts a later write after reopening SQLite", async () => {
    const home = await createTempDir("sqlite-timeline-upstream-as-wave192-recovery-", {
      cleanup: "manual",
    });
    homes.push(home);
    const database = await openDatabase(home);
    const scope: TimelineScope = { agentId: "recovery-agent" };
    const backend = new SqliteTimelineBackend(database);
    backend.create(scope, { epoch: "recovery-epoch" });
    backend.append(scope, [user("kept prompt"), assistant("kept answer")]);
    const beforeHead = backend.head(scope);
    const beforeRows = backend.readRows(scope);

    expect(() =>
      backend.retire(scope, {
        retireFromSeq: 1,
        selectChildren: () => {
          throw new Error("synthetic selector failure");
        },
      }),
    ).toThrow("synthetic selector failure");
    expect(backend.head(scope)).toEqual(beforeHead);
    expect(backend.readRows(scope)).toEqual(beforeRows);

    const committed = backend.retire(scope, { retireFromSeq: 1, selectChildren: () => [] });
    expect(committed.retirement).toEqual({ seq: 3, retireFromSeq: 1 });
    expect(backend.head(scope)).toMatchObject({ seq: 3, size: 0, retirementCount: 1 });
    closeDatabase(database);

    const reopened = await openDatabase(home);
    const reopenedBackend = new SqliteTimelineBackend(reopened);
    expect(reopenedBackend.head(scope)).toMatchObject({
      epoch: "recovery-epoch",
      seq: 3,
      size: 0,
      retirementCount: 1,
    });
    expect(reopenedBackend.readRows(scope)).toEqual([]);
    const afterRecovery = reopenedBackend.append(scope, [user("after recovery")]);
    expect(afterRecovery.rows.map((row) => row.seq)).toEqual([4]);
    expect(reopenedBackend.readRows(scope).map((row) => row.item)).toEqual([
      { type: "user_message", text: "after recovery", messageId: "after recovery" },
    ]);
  });
});
