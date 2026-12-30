import { describe, expect, it } from "vitest";
import { createAgentLastActivityCoalescer } from "./last-activity-coalescer";

describe("agent last-activity coalescer", () => {
  it("keeps only the newest timestamp per agent until the flush boundary", () => {
    const commits: Array<Map<string, Date>> = [];
    const coalescer = createAgentLastActivityCoalescer();
    coalescer.setCommitter((updates) => commits.push(updates));
    const first = new Date("2026-12-28T01:00:00.000Z");
    const newer = new Date("2026-12-28T01:00:02.000Z");
    const other = new Date("2026-12-28T01:00:01.000Z");

    coalescer.enqueue("agent-1", first);
    coalescer.enqueue("agent-1", new Date("2026-12-28T00:59:59.000Z"));
    coalescer.enqueue("agent-1", newer);
    coalescer.enqueue("agent-2", other);
    coalescer.flushNow();

    expect(commits).toHaveLength(1);
    expect([...commits[0]!.entries()]).toEqual([
      ["agent-1", newer],
      ["agent-2", other],
    ]);
  });

  it("deletes pending work, flushes synchronously, and disposes without a late commit", () => {
    const commits: Array<Map<string, Date>> = [];
    const coalescer = createAgentLastActivityCoalescer();
    coalescer.setCommitter((updates) => commits.push(updates));
    const timestamp = new Date("2026-12-28T01:00:00.000Z");

    coalescer.enqueue("agent-1", timestamp);
    coalescer.deletePending("agent-1");
    coalescer.flushNow();
    expect(commits).toEqual([]);

    coalescer.enqueue("agent-2", timestamp);
    coalescer.dispose();
    coalescer.flushNow();
    expect(commits).toEqual([]);
  });
});
