import { describe, expect, it } from "vitest";
import {
  prPanePipelineQueryKey,
  prPanePipelineQueryKind,
  prPaneTimelineQueryKey,
  prPaneTimelineQueryKind,
} from "./query-keys";

describe("pull request pane query keys", () => {
  it("keeps timeline identity scoped by host, checkout, and nullable PR", () => {
    expect(prPaneTimelineQueryKey({ serverId: "host-1", cwd: "/repo", prNumber: 42 })).toEqual([
      prPaneTimelineQueryKind,
      "host-1",
      "/repo",
      42,
    ]);
    expect(prPaneTimelineQueryKey({ serverId: "host-1", cwd: "/repo", prNumber: null })).toEqual([
      prPaneTimelineQueryKind,
      "host-1",
      "/repo",
      null,
    ]);
  });

  it("keeps pipeline identity scoped by pipeline and change-request number", () => {
    expect(
      prPanePipelineQueryKey({
        serverId: "host-1",
        cwd: "/repo",
        pipelineId: 7,
        changeRequestNumber: 42,
      }),
    ).toEqual([prPanePipelineQueryKind, "host-1", "/repo", 7, 42]);
  });
});
