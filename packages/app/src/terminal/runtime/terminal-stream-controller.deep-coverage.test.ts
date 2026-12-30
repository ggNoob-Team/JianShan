import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { TerminalReplayEvent } from "@getpaseo/client";
import { describe, expect, it } from "vitest";
import {
  TerminalStreamController,
  type TerminalStreamControllerClient,
  type TerminalStreamControllerStatus,
} from "./terminal-stream-controller";

interface StreamEventOutput {
  terminalId: string;
  type: "output";
  data: Uint8Array;
}

interface StreamEventReplay {
  terminalId: string;
  type: "replay";
  replay: TerminalReplayEvent;
}

type StreamEvent = StreamEventOutput | StreamEventReplay;

function output(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

class ControllerClient implements TerminalStreamControllerClient {
  private readonly listeners = new Set<(event: StreamEvent) => void>();
  private readonly updates = new Set<(message: SessionOutboundMessage) => void>();
  readonly subscribeCalls: string[] = [];
  readonly releaseCalls: string[] = [];
  readonly resizeCalls: Array<{ terminalId: string; rows: number; cols: number; intent: "claim" }> =
    [];
  nextReady: Array<{ terminalId: string; error?: string }> = [];
  throwOnObserve = false;

  observeTerminal: TerminalStreamControllerClient["observeTerminal"] = (terminalId, receive) => {
    if (this.throwOnObserve) throw new Error("observe failed");
    this.subscribeCalls.push(terminalId);
    const subscriptionId = `subscription-${this.subscribeCalls.length}`;
    const listener = (event: StreamEvent) => {
      if (event.terminalId === terminalId) receive({ ...event, subscriptionId });
    };
    this.listeners.add(listener);
    const readyResult = this.nextReady.shift() ?? { terminalId };
    const ready = readyResult.error
      ? Promise.resolve({
          terminalId,
          subscriptionId,
          slot: 1,
          error: readyResult.error,
          requestId: subscriptionId,
        })
      : Promise.resolve({
          terminalId,
          subscriptionId,
          slot: 1,
          error: null,
          requestId: subscriptionId,
        });
    return {
      subscriptionId,
      ready,
      subscribe: (observer) => {
        this.updates.add(observer.update);
        return () => this.updates.delete(observer.update);
      },
      release: async () => {
        this.listeners.delete(listener);
        this.releaseCalls.push(terminalId);
      },
    };
  };

  sendTerminalInput(
    terminalId: string,
    message: { type: "resize"; rows: number; cols: number; intent?: "claim" | "update" },
  ): void {
    if (message.intent !== "claim") return;
    this.resizeCalls.push({ terminalId, rows: message.rows, cols: message.cols, intent: "claim" });
  }

  emit(event: StreamEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  emitExit(terminalId: string, error: string | null): void {
    const message = {
      type: "terminal_stream_exit",
      payload: {
        terminalId,
        subscriptionId: "ignored",
        ...(error ? { error } : {}),
      },
    } satisfies SessionOutboundMessage;
    for (const update of this.updates) update(message);
  }
}

function harness(client = new ControllerClient()) {
  const statuses: TerminalStreamControllerStatus[] = [];
  const outputs: Array<{ terminalId: string; data: Uint8Array }> = [];
  const replays: Array<{ terminalId: string; replay: TerminalReplayEvent }> = [];
  const exits: string[] = [];
  const controller = new TerminalStreamController({
    client,
    getPreferredSize: () => null,
    onOutput: (value) => outputs.push(value),
    onReplay: (value) => replays.push(value),
    onExit: (terminalId) => exits.push(terminalId),
    onStatusChange: (status) => statuses.push(status),
  });
  return { client, controller, statuses, outputs, replays, exits };
}

describe("terminal stream controller deep coverage", () => {
  it("does not duplicate an attachment and clears it when given a null terminal", async () => {
    const h = harness();
    h.controller.setTerminal({ terminalId: "terminal-1" });
    h.controller.setTerminal({ terminalId: "terminal-1" });
    h.controller.setTerminal({ terminalId: null });
    await Promise.resolve();
    expect(h.client.subscribeCalls).toEqual(["terminal-1"]);
    expect(h.statuses.at(-1)).toEqual({ terminalId: null, isAttaching: false, error: null });
  });

  it("ignores empty, stale, and post-dispose stream events", async () => {
    const h = harness();
    h.controller.setTerminal({ terminalId: "terminal-1" });
    await Promise.resolve();
    h.client.emit({ terminalId: "terminal-1", type: "output", data: output("") });
    h.client.emit({ terminalId: "other", type: "output", data: output("stale") });
    h.client.emit({
      terminalId: "terminal-1",
      type: "replay",
      replay: { type: "data", data: output("") },
    });
    h.controller.dispose();
    h.client.emit({ terminalId: "terminal-1", type: "output", data: output("after dispose") });
    expect(h.outputs).toEqual([]);
    expect(h.replays).toEqual([
      { terminalId: "terminal-1", replay: { type: "data", data: output("") } },
    ]);
  });

  it("forwards non-empty restore and snapshot events", async () => {
    const h = harness();
    h.controller.setTerminal({ terminalId: "terminal-1" });
    await Promise.resolve();
    h.client.emit({
      terminalId: "terminal-1",
      type: "replay",
      replay: { type: "data", data: output("restored") },
    });
    h.client.emit({ terminalId: "terminal-1", type: "replay", replay: { type: "end" } });
    expect(h.replays).toEqual([
      { terminalId: "terminal-1", replay: { type: "data", data: output("restored") } },
      { terminalId: "terminal-1", replay: { type: "end" } },
    ]);
  });

  it("reports a synchronous observe failure and allows a later attachment", async () => {
    const client = new ControllerClient();
    client.throwOnObserve = true;
    const h = harness(client);
    h.controller.setTerminal({ terminalId: "terminal-1" });
    expect(h.statuses.at(-1)).toEqual({
      terminalId: "terminal-1",
      isAttaching: false,
      error: "observe failed",
    });
    client.throwOnObserve = false;
    h.controller.setTerminal({ terminalId: "terminal-1" });
    await Promise.resolve();
    expect(client.subscribeCalls).toEqual(["terminal-1"]);
    expect(h.statuses.at(-1)).toEqual({
      terminalId: "terminal-1",
      isAttaching: false,
      error: null,
    });
  });

  it("handles a clean terminal exit once and ignores stale exit notifications", async () => {
    const h = harness();
    h.controller.setTerminal({ terminalId: "terminal-1" });
    await Promise.resolve();
    h.controller.handleTerminalExit({ terminalId: "other" });
    h.client.emitExit("terminal-1", null);
    h.client.emitExit("terminal-1", null);
    expect(h.exits).toEqual(["terminal-1"]);
    expect(h.client.releaseCalls).toEqual(["terminal-1"]);
    expect(h.statuses.at(-1)).toEqual({
      terminalId: "terminal-1",
      isAttaching: false,
      error: "Terminal exited",
    });
  });
});
