import { describe, expect, it } from "vitest";

import type { AgentTimelineItem } from "../agent-sdk-types.js";
import { AgentTimeline, type TimelineScope } from "./index.js";
import { DeferredTimelineBackend, TIMELINE_CONTRACT_BACKENDS } from "./testing.js";

const scope: TimelineScope = { agentId: "upstream-q70" };

function prompt(text: string, providerMessageId?: string) {
  return {
    item: { type: "user_message" as const, text, messageId: text },
    ...(providerMessageId ? { providerMessageId } : {}),
  };
}

function reply(text: string) {
  return { item: { type: "assistant_message" as const, text } };
}

function texts(items: readonly { item: AgentTimelineItem }[]): string[] {
  return items.map((entry): string =>
    "text" in entry.item ? String(entry.item.text) : entry.item.type,
  );
}

describe.each(TIMELINE_CONTRACT_BACKENDS)("upstream timeline recovery over $name", ({ create }) => {
  it("recovers after a failed append and commits the next event with a clean sequence", async () => {
    const backend = new DeferredTimelineBackend(create());
    const timeline = new AgentTimeline(backend);
    await timeline.create(scope, { epoch: "upstream" });
    backend.failNextAppend = true;

    await expect(timeline.append(scope, [prompt("failed")])).rejects.toThrow("disk full");
    const committed = await timeline.append(scope, [prompt("recovered")]);

    expect(committed.commits).toHaveLength(1);
    expect(committed.commits[0]?.row.seq).toBe(1);
    expect(texts(await timeline.readRows(scope))).toEqual(["recovered"]);
  });

  it("hides every message after a retained provider batch once rewind completes", async () => {
    const timeline = new AgentTimeline(new DeferredTimelineBackend(create()));
    await timeline.create(scope, {
      epoch: "upstream",
      entries: [
        prompt("before"),
        prompt("batch-a", "provider-batch"),
        prompt("batch-b", "provider-batch"),
        reply("batch-answer"),
        prompt("after"),
        reply("later-answer"),
      ],
    });

    const intent = await timeline.beginRewind(scope, "after");
    const cut = { kind: "after", retainedMessageId: "provider-batch" } as const;
    expect(await timeline.judgeRewind(scope, intent.id, ["before", "provider-batch"])).toEqual({
      kind: "applied",
      cut,
    });
    await timeline.recordRewindCut(scope, intent.id, cut);
    const completion = await timeline.completeRewind(scope, intent.id);

    expect(completion.kind).toBe("retired");
    expect(texts(await timeline.readRows(scope))).toEqual([
      "before",
      "batch-a",
      "batch-b",
      "batch-answer",
    ]);
    expect(texts((await timeline.fetch(scope, { direction: "tail", limit: 0 })).rows)).toEqual([
      "before",
      "batch-a",
      "batch-b",
      "batch-answer",
    ]);
  });
});
