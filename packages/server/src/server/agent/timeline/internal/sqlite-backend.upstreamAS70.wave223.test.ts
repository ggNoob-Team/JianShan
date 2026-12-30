import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { createTempDir, removeTempDir } from "../../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { openDaemonDatabase, type DaemonDatabase } from "../../../database/index.js";
import type { AgentMetric, ProviderSwitchTimelineItem } from "../../agent-sdk-types.js";
import type { ProviderSubagentDescriptor } from "../../provider-subagents/store.js";
import {
  type TimelineEntry,
  type TimelineProviderSwitchIntent,
  type TimelineScope,
} from "../index.js";
import { SqliteTimelineBackend, timelineSchema } from "./sqlite-backend.js";

const databases: DaemonDatabase[] = [];
const homes: string[] = [];
const TIMESTAMP = "2026-12-30T00:00:00.000Z";

function user(text: string, clientMessageId: string): TimelineEntry {
  return {
    item: { type: "user_message", text, messageId: clientMessageId, clientMessageId },
    provider: "claude",
    timestamp: TIMESTAMP,
    turnId: "turn-1",
  };
}

function assistant(text: string): TimelineEntry {
  return {
    item: { type: "assistant_message", text, messageId: "assistant-1" },
    provider: "claude",
    timestamp: TIMESTAMP,
    turnId: "turn-1",
  };
}

function descriptor(id: string, title: string): ProviderSubagentDescriptor {
  return {
    id,
    parentAgentId: "wave223-agent",
    parentSubagentId: null,
    provider: "claude",
    title,
    description: null,
    status: "running",
    createdAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    toolCallId: "call-child",
    cwd: null,
    subtitle: null,
  };
}

function switchMarker(): ProviderSwitchTimelineItem {
  return {
    type: "provider_switch",
    fromProvider: "claude",
    toProvider: "codex",
    fromModel: "claude-sonnet",
    toModel: "gpt-5.4",
    fromSessionId: "claude-session",
    toSessionId: null,
    context: {
      includedItems: 2,
      truncated: false,
      charCount: 20,
      budgetChars: 1000,
    },
  };
}

function switchIntent(phase: TimelineProviderSwitchIntent["phase"]): TimelineProviderSwitchIntent {
  return {
    id: "switch-1",
    messageId: "prompt-1",
    fromProvider: "claude",
    fromPersistence: { provider: "claude", sessionId: "claude-session" },
    fromModel: "claude-sonnet",
    toProvider: "codex",
    toConfig: { model: "gpt-5.4", modeId: "auto" },
    targetPersistence: null,
    context: {
      includedItems: 2,
      truncated: false,
      charCount: 20,
      budgetChars: 1000,
    },
    phase,
  };
}

function updateChildDescriptors(children: readonly { subagentId: string }[]) {
  return {
    updates: children.map((child) => ({
      subagentId: child.subagentId,
      descriptor: descriptor(child.subagentId, "after update"),
    })),
    result: children.map((child) => child.subagentId),
  };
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

afterEach(async () => {
  for (const database of databases.splice(0).toReversed()) database.close();
  for (const home of homes.splice(0).toReversed()) await removeTempDir(home);
});

describe("SQLite timeline backend provider and child state", () => {
  test("persists prompt metadata, metrics, provider switches, and child updates", async () => {
    const home = await createTempDir("sqlite-timeline-upstream-as-wave223-methods-", {
      cleanup: "manual",
    });
    homes.push(home);
    const database = await openDatabase(home);
    const backend = new SqliteTimelineBackend(database);
    const scope: TimelineScope = { agentId: "wave223-agent" };
    const childScope: TimelineScope = { agentId: scope.agentId, subagentId: "child-1" };
    const metrics: AgentMetric[] = [{ label: "Tokens", value: "42", tone: "ok" }];

    backend.create(scope, { epoch: "wave223-epoch" });
    backend.append(scope, [user("prompt", "prompt-1"), assistant("answer")]);

    expect(backend.findSubmittedPrompt(scope, "prompt-1")).toMatchObject({
      item: { type: "user_message", text: "prompt", clientMessageId: "prompt-1" },
      provider: "claude",
    });
    expect(backend.attachProviderMessageId(scope, "missing", "provider-missing")).toBeNull();
    expect(
      backend.attachProviderMessageId(scope, "prompt-1", "provider-1", {
        providerPromptText: "expanded prompt",
      }),
    ).toMatchObject({
      item: { type: "user_message", text: "prompt" },
      providerMessageId: "provider-1",
      providerPromptText: "expanded prompt",
    });
    expect(backend.stampTurnMetrics(scope, metrics, { turnId: "turn-1" })).toMatchObject({
      item: { type: "assistant_message", text: "answer" },
      turnMetrics: metrics,
    });
    expect(backend.stampTurnMetrics(scope, metrics, { turnId: "absent" })).toBeNull();
    expect(backend.lastAssistantMessage(scope)).toBe("answer");
    expect(backend.lastAssistantMessage(scope, "turn-1")).toBe("answer");
    expect(backend.lastAssistantMessage(scope, "absent")).toBeNull();
    expect(backend.lastItem(scope)).toEqual({
      type: "assistant_message",
      text: "answer",
      messageId: "assistant-1",
    });

    const preparing = switchIntent("preparing");
    expect(backend.setProviderSwitch(scope, preparing)).toMatchObject({
      providerSwitch: preparing,
    });
    expect(backend.head(scope)?.providerSwitch).toEqual(preparing);
    const committed = backend.commitProviderSwitch(scope, {
      markerEntry: { item: switchMarker(), provider: "codex", timestamp: TIMESTAMP },
      nextIntent: switchIntent("marker_committed"),
    });
    expect(committed.row.item).toEqual(switchMarker());
    expect(committed.head).toMatchObject({
      seq: 3,
      activeSegmentStartSeq: 3,
      providerSwitch: { id: "switch-1", phase: "marker_committed", markerSeq: 3 },
    });
    expect(backend.setProviderSwitch(scope, null).providerSwitch).toBeNull();

    backend.setChild(childScope, descriptor("child-1", "before update"));
    expect(backend.child(childScope)).toEqual({
      subagentId: "child-1",
      descriptor: descriptor("child-1", "before update"),
      retired: false,
    });
    expect(backend.children(scope.agentId)).toEqual([
      { subagentId: "child-1", descriptor: descriptor("child-1", "before update"), retired: false },
    ]);
    expect(backend.updateChildren(scope.agentId, updateChildDescriptors)).toEqual(["child-1"]);
    expect(backend.child(childScope)?.descriptor).toEqual(descriptor("child-1", "after update"));
  });

  test("retains retired rows, blocks retired child updates, and deletes root and child scopes", async () => {
    const home = await createTempDir("sqlite-timeline-upstream-as-wave223-retired-", {
      cleanup: "manual",
    });
    homes.push(home);
    const database = await openDatabase(home);
    const backend = new SqliteTimelineBackend(database);
    const scope: TimelineScope = { agentId: "wave223-retirement-agent" };
    const childScope: TimelineScope = { agentId: scope.agentId, subagentId: "child-1" };

    backend.create(scope, { epoch: "retirement-epoch" });
    backend.create(childScope, { epoch: "child-epoch" });
    backend.append(scope, [user("to retire", "retire-prompt"), assistant("retired answer")]);
    backend.setChild(childScope, descriptor("child-1", "child"));
    backend.append(childScope, [{ item: { type: "assistant_message", text: "child output" } }]);

    const retirement = backend.retire(scope, {
      retireFromSeq: 1,
      selectChildren: (retiredRows, children) => {
        expect(retiredRows).toHaveLength(2);
        expect(children.map((child) => child.subagentId)).toEqual(["child-1"]);
        return ["child-1"];
      },
    });
    expect(retirement.retiredChildIds).toEqual(["child-1"]);
    expect(backend.retiredRows(scope).map((row) => row.item)).toEqual([
      {
        type: "user_message",
        text: "to retire",
        messageId: "retire-prompt",
        clientMessageId: "retire-prompt",
      },
      { type: "assistant_message", text: "retired answer", messageId: "assistant-1" },
    ]);
    expect(backend.readRows(scope)).toEqual([]);
    expect(backend.lastItem(scope)).toBeNull();
    expect(backend.child(childScope)).toMatchObject({ subagentId: "child-1", retired: true });
    expect(backend.updateChildren(scope.agentId, updateChildDescriptors)).toEqual([]);

    backend.delete(childScope);
    expect(backend.child(childScope)).toBeNull();
    backend.delete(scope);
    expect(backend.head(scope)).toBeNull();
    expect(backend.children(scope.agentId)).toEqual([]);
  });
});
