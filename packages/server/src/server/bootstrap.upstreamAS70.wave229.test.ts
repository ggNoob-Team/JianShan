import type express from "express";
import type { Socket } from "node:net";
import { describe, expect, test, vi } from "vitest";

import { createTerminalManager } from "../terminal/terminal-manager.js";
import { createStub } from "./test-utils/class-mocks.js";
import {
  createTerminalActivityRouteHandler,
  fanOutReconciledWorkspaceUpdates,
  formatListenTarget,
  parseListenString,
} from "./bootstrap.js";

interface ResponseState {
  statusCode: number;
  body: unknown;
  ended: boolean;
}

function response(): { state: ResponseState; response: express.Response } {
  const state: ResponseState = { statusCode: 200, body: undefined, ended: false };
  let result: express.Response;
  result = createStub<express.Response>({
    status(code: number) {
      state.statusCode = code;
      return result;
    },
    json(body: unknown) {
      state.body = body;
      state.ended = true;
      return result;
    },
    end() {
      state.ended = true;
      return result;
    },
  });
  return { state, response: result };
}

function request(body: unknown, remoteAddress = "127.0.0.1"): express.Request {
  return createStub<express.Request>({
    body,
    socket: createStub<Socket>({ remoteAddress }),
  });
}

describe("bootstrap offline route and fanout boundaries", () => {
  test("fans out observer sync and emission independently for every session", async () => {
    const events: string[] = [];
    const warnings: unknown[] = [];
    await fanOutReconciledWorkspaceUpdates({
      sessions: [
        {
          syncWorkspaceGitObserversForExternalWorkspaceIds: async () => {
            events.push("sync-1");
            throw new Error("sync failed");
          },
          emitWorkspaceUpdatesForExternalWorkspaceIds: async () => {
            events.push("emit-1");
          },
        },
        {
          syncWorkspaceGitObserversForExternalWorkspaceIds: async () => {
            events.push("sync-2");
          },
          emitWorkspaceUpdatesForExternalWorkspaceIds: async () => {
            events.push("emit-2");
            throw new Error("emit failed");
          },
        },
      ],
      workspaceIds: ["workspace-a", "workspace-b"],
      logger: {
        warn: (context: unknown) => {
          warnings.push(context);
        },
      },
    });

    expect(events.sort()).toEqual(["emit-1", "emit-2", "sync-1", "sync-2"]);
    expect(warnings).toHaveLength(2);
  });

  test("returns precise terminal activity route responses without starting a terminal", async () => {
    const manager = createTerminalManager();
    const validate = vi.spyOn(manager, "validateTerminalActivityToken");
    const update = vi.spyOn(manager, "setTerminalActivity");
    const handler = createTerminalActivityRouteHandler(manager);

    const forbidden = response();
    await handler(
      request({ terminalId: "terminal", token: "token", state: "running" }, "10.0.0.4"),
      forbidden.response,
      () => undefined,
    );
    expect({ status: forbidden.state.statusCode, body: forbidden.state.body }).toEqual({
      status: 403,
      body: { error: "Forbidden" },
    });

    const invalidBody = response();
    await handler(
      request({ terminalId: 42, token: "token", state: "running" }),
      invalidBody.response,
      () => undefined,
    );
    expect({ status: invalidBody.state.statusCode, body: invalidBody.state.body }).toEqual({
      status: 400,
      body: { error: "Invalid terminal activity report" },
    });

    validate.mockReturnValueOnce("invalid");
    const invalidToken = response();
    await handler(
      request({ terminalId: "terminal", token: "wrong", state: "running" }),
      invalidToken.response,
      () => undefined,
    );
    expect(invalidToken.state.statusCode).toBe(403);

    validate.mockReturnValueOnce("valid");
    update.mockResolvedValueOnce(false);
    const unknownTerminal = response();
    await handler(
      request({ terminalId: "terminal", token: "valid", state: "idle" }),
      unknownTerminal.response,
      () => undefined,
    );
    expect(unknownTerminal.state.statusCode).toBe(403);

    validate.mockReturnValueOnce("valid");
    update.mockRejectedValueOnce(new Error("tracker failed"));
    const failure = response();
    await handler(
      request({ terminalId: "terminal", token: "valid", state: "needs-input" }),
      failure.response,
      () => undefined,
    );
    expect({ status: failure.state.statusCode, body: failure.state.body }).toEqual({
      status: 500,
      body: { error: "Failed to update terminal activity" },
    });

    validate.mockReturnValueOnce("valid");
    update.mockResolvedValueOnce(true);
    const success = response();
    await handler(
      request({ terminalId: "terminal", token: "valid", state: "running" }),
      success.response,
      () => undefined,
    );
    expect({
      status: success.state.statusCode,
      body: success.state.body,
      ended: success.state.ended,
    }).toEqual({
      status: 204,
      body: undefined,
      ended: true,
    });
    expect(validate).toHaveBeenCalledTimes(4);
    expect(update).toHaveBeenCalledTimes(3);
  });

  test("parses and formats loopback and TCP listen targets without opening a socket", () => {
    expect(parseListenString("127.0.0.1:6767")).toEqual({
      type: "tcp",
      host: "127.0.0.1",
      port: 6767,
    });
    expect(parseListenString("unix:///tmp/paseo.sock")).toEqual({
      type: "socket",
      path: "/tmp/paseo.sock",
    });
    expect(formatListenTarget({ type: "tcp", host: "127.0.0.1", port: 6767 })).toBe(
      "127.0.0.1:6767",
    );
    expect(formatListenTarget({ type: "socket", path: "/tmp/paseo.sock" })).toBe("/tmp/paseo.sock");
  });
});
