import { expect, test } from "vitest";
import { z } from "zod";

import { defineWorkflow, expr, step, terminal } from "../src/dsl.js";
import {
  createWorkflowEngine,
  type JsonObject,
  type NormalizedIntegrationEvent,
  type WorkflowIntegration,
} from "../src/index.js";
import {
  createFakeAgentRunner,
  createFakeClock,
  createFakeGateSink,
  createMemoryIntegrationConnections,
  createMemoryIntegrationStorage,
  createMemoryWorkflowStore,
} from "../src/testing.js";

function event(id: string, type: string, payload: JsonObject): NormalizedIntegrationEvent {
  return {
    id,
    type,
    connection: "offline-fixture",
    actor: { id: "actor-1", login: "lane-a", isBot: false, isSelfApp: false },
    payload,
    occurredAt: new Date("2026-12-28T00:00:00.000Z"),
  };
}

function createWaitingWorkflow(): {
  workflow: ReturnType<typeof defineWorkflow>;
  integration: WorkflowIntegration;
  deliveries: () => number;
} {
  let delivered = 0;
  const integration: WorkflowIntegration = {
    id: "local",
    steps: {
      await_signal: {
        inputSchema: z.object({ key: z.string() }),
        outcomes: ["ready"],
        async execute(input) {
          return { status: "suspended", waitKey: `signal:${String(input.key)}` };
        },
        async onEvent(incoming, input) {
          delivered += 1;
          if (incoming.type !== "local.signal" || incoming.payload.key !== input.key) {
            return { status: "still_waiting" };
          }
          return { status: "completed", outcome: "ready", output: { delivered: true } };
        },
      },
    },
  };
  const workflow = defineWorkflow({
    id: "upstream-recovery",
    on: { "local.start": {} },
    subject: { key: expr.event("key"), onConflict: "signal" },
    initial: "wait",
    steps: {
      wait: step.integration("local.await_signal", {
        input: { key: expr.event("key") },
        on: { ready: terminal.done("signal_ready") },
      }),
    },
  });
  return { workflow, integration, deliveries: () => delivered };
}

test("workflow engine rehydrates a persisted wait and ignores a duplicate wake after completion", async () => {
  const store = createMemoryWorkflowStore();
  const clock = createFakeClock("2026-12-28T00:00:00.000Z");
  const { workflow, integration, deliveries } = createWaitingWorkflow();
  const engineOptions = {
    store,
    runner: createFakeAgentRunner(),
    gates: createFakeGateSink(),
    integrations: [integration],
    clock,
    storage: createMemoryIntegrationStorage(clock),
    connections: createMemoryIntegrationConnections(),
    workflows: [workflow],
  };
  const firstEngine = createWorkflowEngine(engineOptions);

  const opened = await firstEngine.ingest(event("start-1", "local.start", { key: "release-42" }));
  expect(opened.matchedRuns).toHaveLength(1);
  const runId = opened.matchedRuns[0]?.id;
  if (!runId) throw new Error("workflow did not create a run");
  await expect(firstEngine.getRun(runId)).resolves.toMatchObject({
    id: runId,
    status: "waiting",
    currentState: "wait",
  });

  const recoveredEngine = createWorkflowEngine(engineOptions);
  await expect(recoveredEngine.getRun(runId)).resolves.toMatchObject({
    id: runId,
    status: "waiting",
    currentState: "wait",
  });

  const signal = event("signal-1", "local.signal", { key: "release-42" });
  const resumed = await recoveredEngine.ingest(signal);
  expect(resumed.resumedRuns).toHaveLength(1);
  expect(deliveries()).toBe(1);
  await expect(recoveredEngine.getRun(runId)).resolves.toMatchObject({
    id: runId,
    status: "done",
    terminalReason: "signal_ready",
  });

  const duplicate = await recoveredEngine.ingest(signal);
  expect(duplicate.resumedRuns).toEqual([]);
  expect(deliveries()).toBe(1);
});

test("workflow engine fails an integration output contract without leaving a running attempt", async () => {
  const integration: WorkflowIntegration = {
    id: "local",
    steps: {
      invalid_output: {
        inputSchema: z.object({ value: z.string() }),
        outputSchema: z.object({ accepted: z.boolean() }),
        outcomes: ["ok"],
        async execute() {
          return { status: "completed", outcome: "ok", output: { accepted: "yes" } };
        },
      },
    },
  };
  const workflow = defineWorkflow({
    id: "upstream-output-failure",
    on: { "local.start": {} },
    initial: "validate",
    steps: {
      validate: step.integration("local.invalid_output", {
        input: { value: "fixture" },
        on: { ok: terminal.done("accepted") },
      }),
    },
  });
  const engine = createWorkflowEngine({
    store: createMemoryWorkflowStore(),
    runner: createFakeAgentRunner(),
    gates: createFakeGateSink(),
    integrations: [integration],
    clock: createFakeClock("2026-12-28T00:00:00.000Z"),
    workflows: [workflow],
  });

  const result = await engine.ingest(event("start-invalid", "local.start", {}));
  expect(result.matchedRuns).toHaveLength(1);
  const run = result.matchedRuns[0];
  if (!run) throw new Error("workflow result did not contain a run");
  expect(run.status).toBe("failed");
  expect(run.terminalReason).toContain(
    'integration step "local.invalid_output" output validation failed',
  );
  expect(run.attempts).toEqual([
    expect.objectContaining({
      stepId: "validate",
      status: "failed",
      error: expect.stringContaining("accepted"),
    }),
  ]);
});

test("workflow engine remaps a running execution and drains a queued subject in order", async () => {
  const workflow = defineWorkflow({
    id: "upstream-queued-agent",
    on: { "manual.run": {} },
    subject: { key: expr.event("key"), onConflict: "queue" },
    initial: "work",
    steps: {
      work: step.agent({
        prompt: expr.input("prompt"),
        on: { ok: terminal.done("finished") },
      }),
    },
    inputs: { prompt: { type: "string", default: "offline work" } },
  });
  const runner = createFakeAgentRunner((request) => ({
    status: "running",
    executionId: `transport-${request.runId}`,
  }));
  const engine = createWorkflowEngine({
    store: createMemoryWorkflowStore(),
    runner,
    gates: createFakeGateSink(),
    integrations: [],
    clock: createFakeClock("2026-12-28T00:00:00.000Z"),
    workflows: [workflow],
  });

  const first = await engine.start({ workflowId: workflow.id, subjectKey: "same-subject" });
  expect(first.status).toBe("running");
  expect(first.attempts).toHaveLength(1);
  expect(first.attempts[0]?.executionId).toBe(`transport-${first.id}`);
  expect(runner.requests).toHaveLength(1);

  const [queued, third, parallel] = await Promise.all([
    engine.start({
      workflowId: workflow.id,
      subjectKey: "same-subject",
      inputs: { prompt: "second" },
    }),
    engine.start({
      workflowId: workflow.id,
      subjectKey: "same-subject",
      inputs: { prompt: "third" },
    }),
    engine.start({
      workflowId: workflow.id,
      subjectKey: "independent",
      inputs: { prompt: "parallel" },
    }),
  ]);
  expect(third).toMatchObject({ status: "queued", attempts: [] });
  expect(parallel.status).toBe("running");
  expect(queued.status).toBe("queued");
  expect(new Set([first.id, queued.id, third.id, parallel.id]).size).toBe(4);
  expect(runner.requests.map(({ prompt }) => prompt)).toEqual(["offline work", "parallel"]);
  const original = runner.requests[0];
  if (!original) throw new Error("missing dispatch");

  await expect(
    engine.completeAgentStep({
      runId: first.id,
      executionId: original.executionId,
      outcome: "ok",
    }),
  ).rejects.toThrow(
    `no running agent step attempt with executionId "${original.executionId}" on run "${first.id}"`,
  );

  const completedFirst = await engine.completeAgentStep({
    runId: first.id,
    executionId: `transport-${first.id}`,
    outcome: "ok",
  });
  expect(completedFirst.status).toBe("done");
  expect(completedFirst.terminalReason).toBe("finished");
  expect(runner.requests).toHaveLength(3);
  expect(runner.requests[2]).toMatchObject({ runId: queued.id, prompt: "second", attempt: 1 });
  await expect(engine.getRun(third.id)).resolves.toEqual(third);

  const drained = await engine.getRun(queued.id);
  if (!drained) throw new Error("queued run was not promoted");
  expect(drained.status).toBe("running");
  expect(drained.attempts[0]?.executionId).toBe(`transport-${queued.id}`);

  const completedSecond = await engine.completeAgentStep({
    runId: queued.id,
    executionId: `transport-${queued.id}`,
    output: { result: "second" },
  });
  expect(completedSecond.status).toBe("done");
  expect(completedSecond.terminalReason).toBe("finished");
  expect(completedSecond.attempts[0]?.output).toEqual({ result: "second" });
  expect(runner.requests.map(({ runId, prompt }) => [runId, prompt])).toEqual([
    [first.id, "offline work"],
    [parallel.id, "parallel"],
    [queued.id, "second"],
    [third.id, "third"],
  ]);
  await expect(engine.getRun(parallel.id)).resolves.toEqual(parallel);
  await expect(
    engine.completeAgentStep({
      runId: third.id,
      executionId: `transport-${third.id}`,
      error: "runner lost",
    }),
  ).resolves.toMatchObject({
    status: "failed",
    terminalReason: "runner lost",
    attempts: [{ status: "failed", error: "runner lost" }],
  });
  await expect(
    engine.completeAgentStep({
      runId: third.id,
      executionId: `transport-${third.id}`,
      outcome: "ok",
    }),
  ).rejects.toThrow(
    `no running agent step attempt with executionId "transport-${third.id}" on run "${third.id}"`,
  );
  await expect(engine.cancel(parallel.id, "caller left")).resolves.toMatchObject({
    status: "cancelled",
    terminalReason: "caller left",
  });
  expect(runner.cancelled).toEqual([
    { executionId: `transport-${parallel.id}`, reason: "caller left" },
  ]);
  await expect(engine.listRuns({ status: "running" })).resolves.toEqual([]);
  await expect(engine.listRuns({ status: "queued" })).resolves.toEqual([]);
});

test("workflow engine pauses an in-flight agent, cancels its execution, and resumes from a clean attempt", async () => {
  const workflow = defineWorkflow({
    id: "upstream-pause-agent",
    on: { "manual.run": {} },
    initial: "work",
    steps: {
      work: step.agent({
        prompt: "pause-safe work",
        output: z.object({ report: z.string() }),
        on: {
          ok: terminal.done({
            reason: "completed",
            outputs: {
              report: expr.stepOutput("work", "report"),
              attempt: expr.stepAttempts("work"),
            },
          }),
        },
      }),
    },
  });
  const runner = createFakeAgentRunner(() => ({ status: "running" }));
  const options = {
    store: createMemoryWorkflowStore(),
    runner,
    gates: createFakeGateSink(),
    integrations: [],
    clock: createFakeClock(),
    workflows: [workflow],
  };
  const engine = createWorkflowEngine(options);
  const started = await engine.start({ workflowId: workflow.id });
  const firstExecution = started.attempts[0]?.executionId;
  if (!firstExecution) throw new Error("first agent execution was not recorded");
  expect(started.status).toBe("running");

  const paused = await engine.pause(started.id);
  expect(paused.status).toBe("paused");
  expect(paused.pausedFromStatus).toBe("running");
  expect(paused.attempts[0]?.status).toBe("cancelled");
  expect(runner.cancelled).toEqual([{ executionId: firstExecution, reason: "paused" }]);

  const recovered = createWorkflowEngine(options);
  await expect(recovered.pause(started.id)).resolves.toEqual(paused);
  expect(runner.cancelled).toEqual([{ executionId: firstExecution, reason: "paused" }]);
  const resumed = await recovered.resume(started.id);
  expect(resumed.status).toBe("running");
  expect(resumed.attempts).toHaveLength(2);
  expect(resumed.attempts[1]?.status).toBe("running");
  expect(runner.requests).toHaveLength(2);
  expect(runner.requests[1]?.attempt).toBe(2);

  const secondExecution = resumed.attempts[1]?.executionId;
  if (!secondExecution) throw new Error("Missing recovery attempt");
  expect(secondExecution).not.toBe(firstExecution);
  await expect(
    recovered.completeAgentStep({
      runId: started.id,
      executionId: firstExecution,
      output: { report: "obsolete" },
    }),
  ).rejects.toThrow(
    `no running agent step attempt with executionId "${firstExecution}" on run "${started.id}"`,
  );
  const finished = await recovered.completeAgentStep({
    runId: started.id,
    executionId: secondExecution,
    output: { report: "fresh" },
    outcome: "ok",
  });
  expect(finished.status).toBe("done");
  expect(finished.terminalReason).toBe("completed");
  expect(finished.terminalOutputs).toEqual({ report: "fresh", attempt: 2 });
  await expect(recovered.resume(started.id)).rejects.toThrow(
    `cannot resume run "${started.id}" in status "done"`,
  );
  await expect(recovered.pause(started.id)).rejects.toThrow(
    `cannot pause run "${started.id}" in status "done"`,
  );
  await expect(recovered.cancel(started.id)).resolves.toEqual(finished);
  expect(finished.attempts.map((attempt) => attempt.status)).toEqual(["cancelled", "completed"]);
});

test("recovery keeps an invalid wake failed while paused, without accepting a replacement event", async () => {
  const received: string[] = [];
  const integration: WorkflowIntegration = {
    id: "checks",
    steps: {
      wait: {
        inputSchema: z.object({ key: z.string().min(1, "missing key") }),
        outputSchema: z.object({ result: z.string().min(1, "empty result") }),
        outcomes: ["ready"],
        async execute(input) {
          return { status: "suspended", waitKey: String(input.key) };
        },
        async onEvent(incoming) {
          received.push(incoming.id);
          return { status: "completed", outcome: "ready", output: incoming.payload };
        },
      },
    },
  };
  const workflow = defineWorkflow({
    id: "wake-contract",
    on: { "manual.run": {} },
    initial: "inspect",
    inputs: { key: { type: "string" } },
    steps: {
      inspect: step.integration("checks.wait", {
        input: { key: expr.input("key") },
        on: { ready: terminal.done("checked") },
      }),
    },
  });
  const options = {
    store: createMemoryWorkflowStore(),
    runner: createFakeAgentRunner(),
    gates: createFakeGateSink(),
    clock: createFakeClock(),
    integrations: [integration],
    workflows: [workflow],
  };
  const engine = createWorkflowEngine(options);
  const inputError =
    'integration step "checks.wait" input validation failed: input.key missing key';
  await expect(
    engine.start({ workflowId: workflow.id, inputs: { key: "" } }),
  ).resolves.toMatchObject({
    status: "failed",
    terminalReason: inputError,
    attempts: [{ status: "failed", error: inputError }],
  });
  const active = await engine.start({ workflowId: workflow.id, inputs: { key: "active" } });
  const held = await engine.start({ workflowId: workflow.id, inputs: { key: "held" } });
  await engine.pause(held.id);
  const error =
    'integration wait "checks.wait" output validation failed: output.result empty result';
  const bad = await engine.ingest(event("bad", "checks.report", { result: "" }));
  expect(bad.resumedRuns).toMatchObject([
    { id: active.id, status: "failed", terminalReason: error },
  ]);
  const recovered = createWorkflowEngine(options);
  await expect(recovered.getRun(held.id)).resolves.toMatchObject({
    status: "paused",
    pausedFromStatus: "waiting",
    attempts: [{ stepId: "inspect", status: "failed", error }],
  });
  await expect(recovered.ingest(event("late", "checks.report", { result: "ok" }))).resolves.toEqual(
    { resumedRuns: [], matchedRuns: [] },
  );
  await expect(recovered.resume(held.id)).resolves.toMatchObject({
    status: "failed",
    terminalReason: error,
    attempts: [{ status: "failed", error }],
  });
  expect(received).toEqual(["bad", "bad"]);
  await expect(options.store.listSuspendedWaits()).resolves.toEqual([]);
});

test("one publication wakes only matching workflow waits, leaving the other key to expire exactly once", async () => {
  const workflow = defineWorkflow({
    id: "artifact-consumer",
    on: { "manual.run": {} },
    inputs: { key: { type: "string" } },
    initial: "artifact",
    steps: {
      artifact: step.waitWorkflow({
        workflow: "builder",
        outputKey: expr.input("key"),
        timeout: "10s",
        on: {
          ready: terminal.done({
            reason: "ready",
            outputs: { revision: expr.stepOutput("artifact", "revision") },
          }),
          timeout: terminal.failed("not-built"),
        },
      }),
    },
  });
  const clock = createFakeClock();
  const options = {
    clock,
    store: createMemoryWorkflowStore(),
    runner: createFakeAgentRunner(),
    gates: createFakeGateSink(),
    workflows: [workflow],
    integrations: [],
  };
  const engine = createWorkflowEngine(options);
  const [one, two, other] = await Promise.all(
    ["shared", "shared", "other"].map((key) =>
      engine.start({ workflowId: workflow.id, inputs: { key } }),
    ),
  );
  if (!one || !two || !other) throw new Error("missing consumer");
  const recovered = createWorkflowEngine(options);
  const output = {
    workflowId: "builder",
    outputKey: "shared",
    payload: { outcome: "ready", revision: 71 },
  };
  await expect(
    recovered.publishOutput({ ...output, workflowId: "different-builder" }),
  ).resolves.toEqual({
    output: { ...output, workflowId: "different-builder", publishedAt: clock.now() },
    resumedRuns: [],
  });
  const broadcast = await recovered.publishOutput(output);
  expect(broadcast.output).toEqual({ ...output, publishedAt: clock.now() });
  expect(broadcast.resumedRuns).toMatchObject(
    [one, two].map(({ id }) => ({
      id,
      status: "done",
      terminalReason: "ready",
      terminalOutputs: { revision: 71 },
      attempts: [{ status: "completed", outcome: "ready", output: output.payload }],
    })),
  );
  await expect(recovered.publishOutput(output)).resolves.toEqual({
    output: broadcast.output,
    resumedRuns: [],
  });
  clock.advance(9999);
  await expect(recovered.tick()).resolves.toEqual({ wokenRuns: [] });
  await expect(recovered.getRun(other.id)).resolves.toEqual(other);
  clock.advance(1);
  const tick = await recovered.tick();
  expect(tick.wokenRuns).toMatchObject([
    {
      id: other.id,
      status: "failed",
      terminalReason: "not-built",
      completedAt: clock.now(),
      attempts: [{ status: "completed", outcome: "timeout" }],
    },
  ]);
  const late = await recovered.publishOutput({ ...output, outputKey: "other" });
  expect(late.resumedRuns).toEqual([]);
  await expect(recovered.getRun(other.id)).resolves.toEqual(tick.wokenRuns[0]);
  await expect(recovered.tick()).resolves.toEqual({ wokenRuns: [] });
});

test("an absolute deadline rejects malformed input and competing reviewers commit only one gate decision", async () => {
  const clock = createFakeClock();
  const gates = createFakeGateSink();
  const workflow = defineWorkflow({
    id: "scheduled-review",
    on: { "manual.run": {} },
    inputs: { until: { type: "string" } },
    initial: "delay",
    steps: {
      delay: step.sleep({ until: expr.input("until"), on: { done: "review" } }),
      review: step.gate({
        title: "Ship?",
        choices: [
          { id: "ship", label: "Ship" },
          { id: "stop", label: "Stop" },
        ],
        on: {
          ship: terminal.done({ reason: "approved", outputs: { by: expr.gate("actor") } }),
          stop: terminal.cancelled("rejected"),
        },
      }),
    },
  });
  const options = {
    clock,
    gates,
    store: createMemoryWorkflowStore(),
    runner: createFakeAgentRunner(),
    integrations: [],
    workflows: [workflow],
  };
  const engine = createWorkflowEngine(options);
  const start = (until: string) => engine.start({ workflowId: workflow.id, inputs: { until } });
  const error = 'invalid sleep.until timestamp: "bad-date"';
  await expect(start("bad-date")).resolves.toMatchObject({
    status: "failed",
    terminalReason: error,
    attempts: [{ stepId: "delay", status: "failed", error }],
  });
  const future = new Date(clock.now().getTime() + 5000);
  const delayed = await start(future.toISOString());
  expect(delayed.attempts).toMatchObject([
    { status: "waiting", wait: { kind: "sleep", wakeAt: future } },
  ]);
  expect(gates.opened).toEqual([]);
  const recovered = createWorkflowEngine(options);
  clock.set(future);
  await expect(recovered.tick()).resolves.toMatchObject({
    wokenRuns: [{ id: delayed.id, status: "waiting", currentState: "review" }],
  });
  const [gate] = await recovered.listOpenGates({ runId: delayed.id });
  if (!gate) throw new Error("missing gate");
  const decision = { choice: "ship", actor: "reviewer", note: "checked" };
  const [winner, loser] = await Promise.allSettled([
    recovered.resolveGate(gate.id, decision),
    recovered.resolveGate(gate.id, { choice: "stop" }),
  ]);
  expect(winner).toMatchObject({
    status: "fulfilled",
    value: {
      id: delayed.id,
      status: "done",
      lastGate: decision,
      terminalReason: "approved",
      terminalOutputs: { by: "reviewer" },
    },
  });
  expect(loser).toEqual({
    status: "rejected",
    reason: new Error(`gate "${gate.id}" could not be resolved`),
  });
  expect(gates.resolved).toEqual([
    { ...gate, status: "resolved", resolution: { ...decision, resolvedAt: future } },
  ]);
  await expect(recovered.resolveGate(gate.id, decision)).rejects.toThrow(
    `gate "${gate.id}" is already resolved`,
  );
  const immediate = await start(future.toISOString());
  expect(immediate.attempts).toMatchObject([
    { stepId: "delay", status: "completed", outcome: "done" },
    { stepId: "review", status: "waiting" },
  ]);
  const abandoned = gates.opened[1];
  if (!abandoned) throw new Error("missing second gate");
  await expect(recovered.cancel(immediate.id, "withdrawn")).resolves.toMatchObject({
    status: "cancelled",
    terminalReason: "withdrawn",
    attempts: [{ status: "completed" }, { status: "cancelled", error: "withdrawn" }],
  });
  await expect(recovered.resolveGate(abandoned.id, decision)).rejects.toThrow(
    `gate "${abandoned.id}" is already cancelled`,
  );
  await expect(recovered.listOpenGates()).resolves.toEqual([]);
});
