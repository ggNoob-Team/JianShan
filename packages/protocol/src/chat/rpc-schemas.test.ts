import { describe, expect, it } from "vitest";
import {
  ChatCreateRequestSchema,
  ChatCreateResponseSchema,
  ChatDeleteRequestSchema,
  ChatDeleteResponseSchema,
  ChatInspectRequestSchema,
  ChatInspectResponseSchema,
  ChatListRequestSchema,
  ChatListResponseSchema,
  ChatPostRequestSchema,
  ChatPostResponseSchema,
  ChatReadRequestSchema,
  ChatReadResponseSchema,
  ChatWaitRequestSchema,
  ChatWaitResponseSchema,
} from "./rpc-schemas.js";

const room = {
  id: "room-1",
  name: "Build",
  purpose: "Coordinate work",
  createdAt: "2026-12-28T00:00:00.000Z",
  updatedAt: "2026-12-28T00:01:00.000Z",
  messageCount: 1,
  lastMessageAt: "2026-12-28T00:01:00.000Z",
};

const message = {
  id: "message-1",
  roomId: "room-1",
  authorAgentId: "agent-1",
  body: "Ready",
  replyToMessageId: null,
  mentionAgentIds: [],
  createdAt: "2026-12-28T00:01:00.000Z",
};

describe("chat RPC schemas", () => {
  it("parses create, list, inspect, and delete requests and responses", () => {
    expect(
      ChatCreateRequestSchema.parse({ type: "chat/create", requestId: "r1", name: "Build" }),
    ).toEqual({
      type: "chat/create",
      requestId: "r1",
      name: "Build",
    });
    expect(
      ChatCreateResponseSchema.parse({
        type: "chat/create/response",
        payload: { requestId: "r1", room, error: null },
      }),
    ).toEqual({ type: "chat/create/response", payload: { requestId: "r1", room, error: null } });
    expect(ChatListRequestSchema.parse({ type: "chat/list", requestId: "r2" })).toEqual({
      type: "chat/list",
      requestId: "r2",
    });
    expect(
      ChatListResponseSchema.parse({
        type: "chat/list/response",
        payload: { requestId: "r2", rooms: [room], error: null },
      }),
    ).toEqual({
      type: "chat/list/response",
      payload: { requestId: "r2", rooms: [room], error: null },
    });
    expect(
      ChatInspectRequestSchema.parse({ type: "chat/inspect", requestId: "r3", room: "room-1" }),
    ).toEqual({
      type: "chat/inspect",
      requestId: "r3",
      room: "room-1",
    });
    expect(
      ChatInspectResponseSchema.parse({
        type: "chat/inspect/response",
        payload: { requestId: "r3", room, error: null },
      }),
    ).toEqual({ type: "chat/inspect/response", payload: { requestId: "r3", room, error: null } });
    expect(
      ChatDeleteRequestSchema.parse({ type: "chat/delete", requestId: "r4", room: "room-1" }),
    ).toEqual({
      type: "chat/delete",
      requestId: "r4",
      room: "room-1",
    });
    expect(
      ChatDeleteResponseSchema.parse({
        type: "chat/delete/response",
        payload: { requestId: "r4", room: null, error: "not found" },
      }),
    ).toEqual({
      type: "chat/delete/response",
      payload: { requestId: "r4", room: null, error: "not found" },
    });
  });

  it("parses post, read, and wait requests and responses", () => {
    expect(
      ChatPostRequestSchema.parse({
        type: "chat/post",
        requestId: "r5",
        room: "room-1",
        body: "Ready",
        authorAgentId: "agent-1",
        replyToMessageId: "message-0",
      }),
    ).toEqual({
      type: "chat/post",
      requestId: "r5",
      room: "room-1",
      body: "Ready",
      authorAgentId: "agent-1",
      replyToMessageId: "message-0",
    });
    expect(
      ChatPostResponseSchema.parse({
        type: "chat/post/response",
        payload: { requestId: "r5", message, error: null },
      }),
    ).toEqual({ type: "chat/post/response", payload: { requestId: "r5", message, error: null } });
    expect(
      ChatReadRequestSchema.parse({
        type: "chat/read",
        requestId: "r6",
        room: "room-1",
        limit: 20,
        since: "2026-12-28T00:00:00.000Z",
        authorAgentId: "agent-1",
      }),
    ).toEqual({
      type: "chat/read",
      requestId: "r6",
      room: "room-1",
      limit: 20,
      since: "2026-12-28T00:00:00.000Z",
      authorAgentId: "agent-1",
    });
    expect(
      ChatReadResponseSchema.parse({
        type: "chat/read/response",
        payload: { requestId: "r6", messages: [message], error: null },
      }),
    ).toEqual({
      type: "chat/read/response",
      payload: { requestId: "r6", messages: [message], error: null },
    });
    expect(
      ChatWaitRequestSchema.parse({
        type: "chat/wait",
        requestId: "r7",
        room: "room-1",
        afterMessageId: "message-1",
        timeoutMs: 5_000,
      }),
    ).toEqual({
      type: "chat/wait",
      requestId: "r7",
      room: "room-1",
      afterMessageId: "message-1",
      timeoutMs: 5_000,
    });
    expect(
      ChatWaitResponseSchema.parse({
        type: "chat/wait/response",
        payload: { requestId: "r7", messages: [], timedOut: true, error: null },
      }),
    ).toEqual({
      type: "chat/wait/response",
      payload: { requestId: "r7", messages: [], timedOut: true, error: null },
    });
  });

  it("rejects invalid chat discriminators and negative limits", () => {
    expect(
      ChatCreateRequestSchema.safeParse({ type: "chat/list", requestId: "r1", name: "Build" })
        .success,
    ).toBe(false);
    expect(
      ChatReadRequestSchema.safeParse({
        type: "chat/read",
        requestId: "r1",
        room: "room-1",
        limit: -1,
      }).success,
    ).toBe(false);
    expect(
      ChatWaitRequestSchema.safeParse({
        type: "chat/wait",
        requestId: "r1",
        room: "room-1",
        timeoutMs: 1.5,
      }).success,
    ).toBe(false);
  });
});
