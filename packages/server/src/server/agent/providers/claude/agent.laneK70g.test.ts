import { describe, expect, it } from "vitest";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentTimelineItem } from "../../agent-sdk-types.js";
import { extractUserMessageText } from "./agent.js";
import { ClaudeSidechainTracker } from "./sidechain-tracker.js";
import { parsePartialJsonObject } from "./partial-json.js";

describe("Claude lane K streamed boundary behavior", () => {
  it("normalizes transcript noise and preserves meaningful multi-block user text", () => {
    expect(extractUserMessageText("<system-reminder>internal</system-reminder>")).toBe(
      "<system-reminder>internal</system-reminder>",
    );
    expect(
      extractUserMessageText([
        { type: "text", text: "  First request  " },
        { type: "text", text: "[Request interrupted by user]" },
        { type: "text", text: "Second request" },
      ]),
    ).toBe("First request\n\nSecond request");
    expect(
      extractUserMessageText([
        { type: "text", text: "<local-command-stdout>noise</local-command-stdout>" },
      ]),
    ).toBeNull();
  });

  it("preserves complete JSON prefixes while rejecting incomplete nested values", () => {
    expect(parsePartialJsonObject(' { "command": "printf \\\"ok\\\"", "count": 2 } ')).toEqual({
      value: { command: 'printf "ok"', count: 2 },
      complete: true,
    });
    expect(parsePartialJsonObject('{"command":"echo","nested":{"path":"src/fi')).toEqual({
      value: { command: "echo" },
      complete: false,
    });
    expect(parsePartialJsonObject('{"items":[true,false,null],"tail":"done')).toEqual({
      value: { items: [true, false, null] },
      complete: false,
    });
    expect(parsePartialJsonObject('{"unicode":"\\u004')).toEqual({
      value: {},
      complete: false,
    });
    expect(parsePartialJsonObject('{"number":-12.5e+2} trailing')).toEqual({
      value: { number: -1250 },
      complete: false,
    });
  });

  it("emits sidechain action updates, deduplicates repeated frames, and preserves settled parent output", () => {
    const tracker = new ClaudeSidechainTracker({
      getToolInput: () => ({
        name: "researcher",
        subagent_type: "Explore",
        description: "Inspect files",
      }),
      isDescriptorOwnedElsewhere: () => false,
      needsSyntheticParentToolCard: () => true,
      getSettledParentToolCall: () => {
        const settled: Extract<AgentTimelineItem, { type: "tool_call" }> = {
          type: "tool_call",
          callId: "task-1",
          name: "Task",
          status: "completed",
          error: null,
          detail: {
            type: "sub_agent",
            description: "already completed",
            log: "[Bash] prior action",
          },
        };
        return settled;
      },
    });
    const frame = (id: string, command: string): SDKMessage =>
      ({
        type: "assistant",
        parent_tool_use_id: "task-1",
        message: {
          id: `msg-${id}`,
          container: null,
          content: [{ type: "tool_use", id, name: "Bash", input: { command } }],
          context_management: null,
          diagnostics: null,
          model: "claude-sonnet-4-6",
          role: "assistant",
          stop_details: null,
          stop_reason: "tool_use",
          stop_sequence: null,
          type: "message",
          usage: {
            input_tokens: 1,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 1,
            cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
            inference_geo: "local",
            iterations: [],
            output_tokens_details: { thinking_tokens: 0 },
            server_tool_use: { web_fetch_requests: 0, web_search_requests: 0 },
            service_tier: "standard",
            speed: "standard",
          },
        },
        uuid: "00000000-0000-0000-0000-000000000021",
        session_id: "lane-k70g-session",
      }) satisfies SDKMessage;

    const first = tracker.handleMessage(frame("child-tool-1", "ls"), "task-1");
    expect(first).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "provider_subagent",
          event: expect.objectContaining({
            type: "upsert",
            status: "running",
            toolCallId: "task-1",
          }),
        }),
        expect.objectContaining({
          type: "provider_subagent",
          event: expect.objectContaining({
            type: "timeline",
            item: expect.objectContaining({
              type: "tool_call",
              callId: "child-tool-1",
              status: "running",
            }),
          }),
        }),
        expect.objectContaining({
          type: "timeline",
          item: expect.objectContaining({
            type: "tool_call",
            callId: "task-1",
            status: "completed",
            detail: expect.objectContaining({ type: "sub_agent", log: "" }),
          }),
        }),
      ]),
    );
    expect(tracker.handleMessage(frame("child-tool-1", "ls"), "task-1")).toEqual([]);

    const second = tracker.handleMessage(frame("child-tool-2", "pwd"), "task-1");
    expect(second).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "provider_subagent",
          event: expect.objectContaining({
            type: "timeline",
            item: expect.objectContaining({
              callId: "child-tool-2",
              status: "running",
            }),
          }),
        }),
      ]),
    );
    expect(tracker.finish("task-1", "failed")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "provider_subagent",
          event: expect.objectContaining({ type: "upsert", status: "failed" }),
        }),
      ]),
    );
    expect(tracker.finish("task-1", "completed")).toEqual([]);
  });
});
