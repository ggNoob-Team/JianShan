import { describe, expect, it } from "vitest";
import { buildDraftAgentSetup, resolveClientSlashCommand } from "./index";
import type { Agent } from "@/stores/session-store";

function agent(overrides: Partial<Agent> = {}): Agent {
  const timestamp = new Date("2026-12-01T00:00:00.000Z");
  return {
    serverId: "server-a",
    id: "agent-a",
    provider: "codex",
    status: "idle",
    createdAt: timestamp,
    updatedAt: timestamp,
    lastUserMessageAt: timestamp,
    lastActivityAt: timestamp,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Agent",
    cwd: "/workspace",
    model: null,
    thinkingOptionId: null,
    parentAgentId: null,
    labels: {},
    turn: { phase: "idle", cancellationRequestId: null },
    ...overrides,
  };
}

describe("client slash commands", () => {
  it("rejects slash commands with trailing whitespace-separated arguments", () => {
    expect(resolveClientSlashCommand({ text: "/exit\nreason", hasAttachments: false })).toBeNull();
    expect(resolveClientSlashCommand({ text: " /new extra ", hasAttachments: false })).toBeNull();
  });

  it("rejects an empty slash name and attachment submissions", () => {
    expect(resolveClientSlashCommand({ text: " / ", hasAttachments: false })).toBeNull();
    expect(resolveClientSlashCommand({ text: "/clear", hasAttachments: true })).toBeNull();
  });

  it("uses runtime values when the top-level draft settings are absent", () => {
    expect(
      buildDraftAgentSetup(
        agent({
          runtimeInfo: {
            provider: "codex",
            sessionId: "session-a",
            model: "runtime-model",
            modeId: "runtime-mode",
            thinkingOptionId: "runtime-thinking",
          },
        }),
      ),
    ).toEqual({
      provider: "codex",
      cwd: "/workspace",
      modeId: "runtime-mode",
      model: "runtime-model",
      thinkingOptionId: "runtime-thinking",
      providerOptions: {},
    });
  });

  it("does not share feature values between draft setups", () => {
    const first = buildDraftAgentSetup(agent({ options: { web: true } }));
    const second = buildDraftAgentSetup(agent());

    expect(first.providerOptions).toEqual({ web: true });
    expect(second.providerOptions).toEqual({});
  });
});
