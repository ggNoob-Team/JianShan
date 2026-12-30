import { expect, test, vi } from "vitest";
import { DaemonClientRuntimeMetrics } from "./daemon-client-runtime-metrics.js";

test("runtime metrics aggregate messages, streams, binary frames, and handler timing", () => {
  const info = vi.fn();
  const metrics = new DaemonClientRuntimeMetrics(
    { info },
    {
      connectionPath: "relay",
      serverId: "server-metrics",
      getConnectionStatus: () => "connected",
    },
    { windowMs: 60_000 },
  );
  metrics.recordMessage("status", 12, 1.25);
  metrics.recordMessage("status", 8, 4.5);
  metrics.recordBinaryFrame("terminal_output", 32, 2.4);
  metrics.recordAgentStream({
    agentId: "agent-1",
    timestamp: "2026-12-28T00:00:00.000Z",
    event: {
      type: "attention_required",
      provider: "codex",
      reason: "finished",
      timestamp: "2026-12-28T00:00:00.000Z",
      shouldNotify: true,
    },
  });
  metrics.flush();

  expect(info).toHaveBeenCalledTimes(1);
  const [payload, message] = info.mock.calls[0] ?? [];
  expect(message).toBe("ws_runtime_metrics_client");
  expect(payload).toMatchObject({
    final: false,
    connectionPath: "relay",
    serverId: "server-metrics",
    connectionStatus: "connected",
    inboundMessageTypesTop: [["status", 2]],
    inboundMessageBytesTop: [
      ["binary:terminal_output", 32],
      ["status", 20],
    ],
    inboundAgentStreamTypesTop: [["attention_required", 1]],
    inboundAgentStreamAgentsTop: [["agent-1", 1]],
    inboundBinaryFrameTypesTop: [["terminal_output", 1]],
  });
  expect(payload.handlerTimingTop).toEqual([
    { type: "status", count: 2, totalMs: 6, avgMs: 2.88, maxMs: 4.5 },
    { type: "binary:terminal_output", count: 1, totalMs: 2, avgMs: 2.4, maxMs: 2.4 },
  ]);
});

test("runtime metrics suppress empty non-final flushes and emit a final empty snapshot", () => {
  const info = vi.fn();
  const metrics = new DaemonClientRuntimeMetrics(
    { info },
    { connectionPath: "direct", serverId: null, getConnectionStatus: () => "idle" },
  );
  metrics.flush();
  expect(info).not.toHaveBeenCalled();
  metrics.flush({ final: true });
  expect(info).toHaveBeenCalledWith(
    expect.objectContaining({ final: true, serverId: null, connectionStatus: "idle" }),
    "ws_runtime_metrics_client",
  );
});
