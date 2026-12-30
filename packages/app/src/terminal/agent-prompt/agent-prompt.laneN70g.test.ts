import { describe, expect, it, vi } from "vitest";
import { assessTerminalCommand } from "./command-safety";
import { buildOperatorObservationPrompt, parseOperatorDecision } from "./command-plan";
import { runTerminalOperatorLoop, type TerminalOperatorLoopEvent } from "./operator-loop";
import {
  archiveTerminalOperatorSession,
  ensureTerminalOperatorSession,
  TerminalOperatorError,
  type TerminalOperatorClient,
  type TerminalOperatorSession,
} from "./operator-session";

function createLoopInput(
  replies: string[],
  overrides: Partial<Parameters<typeof runTerminalOperatorLoop>[0]> = {},
) {
  const prompts: string[] = [];
  const events: TerminalOperatorLoopEvent[] = [];
  const executed: string[][] = [];
  const approvals: string[] = [];
  const input = {
    request: "inspect the repository",
    cwd: "/offline/repo",
    signal: new AbortController().signal,
    sendPrompt: async (prompt: string) => {
      prompts.push(prompt);
    },
    waitForReply: async () => {
      const reply = replies.shift();
      if (!reply) throw new Error("reply queue exhausted");
      return reply;
    },
    requestApproval: async ({ commands }: { commands: Array<{ command: string }> }) => {
      approvals.push(...commands.map((command) => command.command));
      return "run" as const;
    },
    executeCommands: async (commands: string[]) => {
      executed.push(commands);
      return { output: "offline output", canceled: false };
    },
    onEvent: (event: TerminalOperatorLoopEvent) => events.push(event),
    ...overrides,
  };
  return { input, prompts, events, executed, approvals };
}

describe("terminal command safety and previews", () => {
  it("distinguishes safe inspection, approval, shell syntax, and destructive commands", () => {
    expect(assessTerminalCommand("git status")).toEqual({
      risk: "safe",
      reason: "read-only command",
    });
    expect(assessTerminalCommand("npm run build")).toEqual({
      risk: "confirm",
      reason: "command can execute project code",
    });
    expect(assessTerminalCommand("echo $(whoami)")).toEqual({
      risk: "confirm",
      reason: "shell redirection or expansion is present",
    });
    expect(assessTerminalCommand("rm -rf /")).toEqual({
      risk: "blocked",
      reason: "recursive delete of a root or home target",
    });
    expect(assessTerminalCommand("echo 'value > 1'")).toEqual({
      risk: "safe",
      reason: "read-only command",
    });
  });

  it("normalizes JSON, fenced JSON, and legacy command replies without executing them", () => {
    expect(parseOperatorDecision('{"action":"run","commands":[" ls ","$ pwd"]}')).toEqual({
      type: "commands",
      commands: ["ls", "pwd"],
      note: null,
    });
    expect(parseOperatorDecision('```json\n{"action":"finish","conclusion":"done"}\n```')).toEqual({
      type: "finish",
      conclusion: "done",
    });
    expect(parseOperatorDecision("```sh\necho one\nprintf two\n```")).toEqual({
      type: "commands",
      commands: ["echo one", "printf two"],
      note: null,
    });
    expect(
      buildOperatorObservationPrompt({
        cwd: "/offline/repo",
        observation: {
          type: "blocked",
          round: 2,
          commands: ["rm -rf /"],
          reasons: ["destructive"],
        },
      }),
    ).toContain("These commands were not executed");
  });
});

describe("terminal operator loop", () => {
  it("blocks destructive commands, executes the next safe round, and finishes", async () => {
    const harness = createLoopInput([
      '{"action":"run","commands":["rm -rf /"]}',
      '{"action":"run","commands":["echo ready"]}',
      '{"action":"finish","conclusion":"repository inspected"}',
    ]);

    await expect(runTerminalOperatorLoop(harness.input)).resolves.toEqual({
      status: "done",
      conclusion: "repository inspected",
    });
    expect(harness.executed).toEqual([["echo ready"]]);
    expect(harness.approvals).toEqual([]);
    expect(harness.events.map((event) => event.type)).toEqual([
      "planning",
      "blocked",
      "planning",
      "executing",
      "executed",
      "planning",
      "finished",
    ]);
  });

  it("does not execute a confirmation command after the user rejects it", async () => {
    const harness = createLoopInput(
      [
        '{"action":"run","commands":["npm run build"]}',
        '{"action":"finish","conclusion":"not run"}',
      ],
      {
        requestApproval: async () => "reject" as const,
      },
    );

    await expect(runTerminalOperatorLoop(harness.input)).resolves.toEqual({
      status: "done",
      conclusion: "not run",
    });
    expect(harness.executed).toEqual([]);
    expect(harness.events.map((event) => event.type)).toEqual([
      "planning",
      "approval_required",
      "rejected",
      "planning",
      "finished",
    ]);
  });

  it("returns canceled before sending a prompt when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const harness = createLoopInput([], { signal: controller.signal });

    await expect(runTerminalOperatorLoop(harness.input)).resolves.toEqual({ status: "canceled" });
    expect(harness.prompts).toEqual([]);
    expect(harness.events).toEqual([{ type: "canceled" }]);
  });
});

describe("terminal operator session lifecycle", () => {
  function client(overrides: Partial<TerminalOperatorClient> = {}): TerminalOperatorClient {
    return {
      supportsBackgroundWorkspaces: () => true,
      createWorkspace: async () => ({
        workspace: { id: "workspace-new" },
        agent: { id: "agent-new" },
      }),
      setAgentModel: async () => undefined,
      archiveWorkspace: async () => undefined,
      ...overrides,
    };
  }

  const existing: TerminalOperatorSession = {
    workspaceId: "workspace-old",
    agentId: "agent-old",
    provider: "codex",
    model: "model-old",
  };

  it("reuses a same-provider session and updates only a changed model", async () => {
    const setAgentModel = vi.fn(async () => undefined);
    const result = await ensureTerminalOperatorSession({
      client: client({ setAgentModel }),
      existing,
      provider: "codex",
      model: "model-new",
      cwd: "/offline/repo",
      projectId: null,
    });

    expect(result).toEqual({ ...existing, model: "model-new" });
    expect(setAgentModel).toHaveBeenCalledWith("agent-old", "model-new");
  });

  it("archives an incompatible session before creating a background replacement", async () => {
    const archiveWorkspace = vi.fn(async () => undefined);
    let createdInput: Parameters<TerminalOperatorClient["createWorkspace"]>[0] | null = null;
    const createWorkspace = vi.fn(
      async (input: Parameters<TerminalOperatorClient["createWorkspace"]>[0]) => {
        createdInput = input;
        return {
          workspace: { id: "workspace-new" },
          agent: { id: "agent-new" },
        };
      },
    );
    const result = await ensureTerminalOperatorSession({
      client: client({ archiveWorkspace, createWorkspace }),
      existing,
      provider: "claude",
      model: null,
      cwd: "/offline/repo",
      projectId: "project-1",
    });

    expect(result).toEqual({
      workspaceId: "workspace-new",
      agentId: "agent-new",
      provider: "claude",
      model: null,
    });
    expect(archiveWorkspace).toHaveBeenCalledWith("workspace-old");
    expect(createWorkspace).toHaveBeenCalledTimes(1);
    expect(createdInput).toMatchObject({
      background: true,
      source: { kind: "directory", path: "/offline/repo", projectId: "project-1" },
    });
  });

  it("reports unsupported and failed creation without running a command", async () => {
    await expect(
      ensureTerminalOperatorSession({
        client: client({ supportsBackgroundWorkspaces: () => false }),
        existing: null,
        provider: "codex",
        model: null,
        cwd: "/offline/repo",
        projectId: null,
      }),
    ).rejects.toMatchObject({ code: "unsupported_host" } satisfies Partial<TerminalOperatorError>);

    await expect(
      ensureTerminalOperatorSession({
        client: client({
          createWorkspace: async () => ({ error: "offline create failure", workspace: null }),
        }),
        existing: null,
        provider: "codex",
        model: null,
        cwd: "/offline/repo",
        projectId: null,
      }),
    ).rejects.toMatchObject({ code: "create_failed", message: "offline create failure" });
  });

  it("swallows cleanup failures while the terminal closes", async () => {
    const archiveWorkspace = vi.fn(async () => {
      throw new Error("already gone");
    });
    await expect(
      archiveTerminalOperatorSession({ archiveWorkspace }, existing),
    ).resolves.toBeUndefined();
    expect(archiveWorkspace).toHaveBeenCalledWith("workspace-old");
  });
});
