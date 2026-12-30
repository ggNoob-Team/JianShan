import { afterEach, expect, test, vi } from "vitest";

import {
  MOCK_LOAD_TEST_DEFAULT_MODEL_ID,
  MockLoadTestAgentClient,
} from "./mock-load-test-agent.js";
import type { AgentStreamEvent } from "../agent-sdk-types.js";

afterEach(() => {
  vi.useRealTimers();
});

test("mock catalog exposes selectable and legacy models with distinct load profiles", async () => {
  const catalog = await new MockLoadTestAgentClient().fetchCatalog({
    scope: "workspace",
    cwd: "/tmp/mock-lane-a70h",
    force: false,
  });
  const models = new Map(catalog.models.map((model) => [model.id, model]));

  expect(models.get(MOCK_LOAD_TEST_DEFAULT_MODEL_ID)).toMatchObject({
    provider: "mock",
    id: MOCK_LOAD_TEST_DEFAULT_MODEL_ID,
    isDefault: true,
    metadata: { durationMs: 300_000, intervalMs: 40 },
  });
  expect(models.get("legacy-five-minute-stream")).toMatchObject({
    isSelectable: false,
    metadata: { durationMs: 300_000, intervalMs: 40 },
  });
  expect(models.get("bursty-stream")).toMatchObject({
    metadata: { burstMinTokens: 1, burstMaxTokens: 40, burstGapMs: 90 },
  });
});

test("mock questions resolve through denial, clear permissions, and finish the active turn", async () => {
  vi.useFakeTimers();
  const session = await new MockLoadTestAgentClient().createSession({
    provider: "mock",
    cwd: "/tmp/mock-lane-a70h",
    model: "ten-second-stream",
  });
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  const result = session.run("Emit synthetic questions for the deployment.");

  await vi.advanceTimersByTimeAsync(0);
  const requested = events.find(
    (event): event is Extract<AgentStreamEvent, { type: "permission_requested" }> =>
      event.type === "permission_requested",
  );
  expect(requested).toEqual({
    type: "permission_requested",
    provider: "mock",
    turnId: expect.any(String),
    request: expect.objectContaining({
      provider: "mock",
      name: "MockQuestions",
      kind: "question",
      input: expect.objectContaining({
        questions: expect.arrayContaining([
          expect.objectContaining({
            header: "surface",
            question: "Which surface should this apply to?",
          }),
        ]),
      }),
    }),
  });
  const requestId = requested?.request.id;
  if (!requestId) throw new Error("Mock question permission was not emitted");

  await session.respondToPermission(requestId, {
    behavior: "deny",
    message: "Not this time",
  });
  await expect(result).resolves.toMatchObject({
    sessionId: session.id,
    finalText: "Synthetic questions resolved",
    timeline: [],
    canceled: false,
  });
  expect(session.getPendingPermissions()).toEqual([]);
  expect(events.map((event) => event.type)).toEqual([
    "turn_started",
    "timeline",
    "permission_requested",
    "permission_resolved",
    "turn_completed",
  ]);
});

test("mock provider failure terminalizes cleanly and allows the next configured response", async () => {
  vi.useFakeTimers();
  const session = await new MockLoadTestAgentClient().createSession({
    provider: "mock",
    cwd: "/tmp/mock-lane-a70h",
    model: "e2e-fast-stream",
    providerOptions: { mockAssistantResponses: ["Recovered response"] },
  });
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));

  const failed = session.run("Emit a synthetic turn failure.");
  await vi.advanceTimersByTimeAsync(0);
  await expect(failed).resolves.toEqual({
    sessionId: session.id,
    finalText: "",
    timeline: [],
    canceled: false,
  });
  expect(events.at(-1)).toEqual({
    type: "turn_failed",
    provider: "mock",
    turnId: expect.any(String),
    error: "Requested mock provider failure",
  });

  const recovered = session.run("Continue after failure.");
  await vi.advanceTimersByTimeAsync(0);
  await expect(recovered).resolves.toMatchObject({
    sessionId: session.id,
    finalText: "Recovered response",
    canceled: false,
  });
  expect(events.filter((event) => event.type === "turn_failed")).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ type: "turn_completed", provider: "mock" });
});

test("mock steer transport failure is retryable while interrupt cleans the replay turn", async () => {
  vi.useFakeTimers();
  const session = await new MockLoadTestAgentClient().createSession({
    provider: "mock",
    cwd: "/tmp/mock-lane-a70h",
    model: "ten-second-stream",
    providerOptions: { mockSteerAmbiguousFailures: 1 },
  });
  if (typeof session.steerActiveTurn !== "function") {
    throw new Error("Mock load-test session does not support active-turn steering");
  }
  const steerActiveTurn = session.steerActiveTurn.bind(session);
  const events: AgentStreamEvent[] = [];
  session.subscribe((event) => events.push(event));
  const started = await session.startTurn("Replay a codex-shaped foreground shell tool call.");

  await expect(
    steerActiveTurn("retry the command", { expectedTurnId: started.turnId }),
  ).rejects.toThrow("Requested mock steer transport failure");
  await expect(
    steerActiveTurn("retry the command", { expectedTurnId: started.turnId }),
  ).resolves.toEqual({ status: "accepted" });

  await vi.advanceTimersByTimeAsync(0);
  await session.interrupt();
  expect(events.at(-1)).toEqual({
    type: "turn_canceled",
    provider: "mock",
    reason: "Interrupted",
    turnId: started.turnId,
  });
  expect(session.getPendingPermissions()).toEqual([]);
});
