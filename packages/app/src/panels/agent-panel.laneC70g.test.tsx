/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { agentPanelRegistration } from "./agent-panel";

// The registered descriptor uses the live session and turn selectors. The chat-only
// features would otherwise mount the Expo navigation and native editor dependencies.
vi.mock("@/mobile-panels/switch-cover", () => ({
  useSwitchDestination: () => null,
  useSwitchDestinationReport: vi.fn(),
}));
vi.mock("@/hosts/host-refusal-alert", () => ({ HostRefusalAlert: () => null }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({ navigateToWorkspace: vi.fn() }));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({ openWorkspaceChanges: vi.fn() }));
vi.mock("@/workspace/open-in-file-manager/outside-folder", () => ({
  useOpenOutsideWorkspaceFolder: () => vi.fn(),
}));
vi.mock("@/file-explorer/workspace-tree", () => ({ openWorkspaceExplorerDirectory: vi.fn() }));
vi.mock("@/workspace/archive-undo", () => ({ useWorkspaceArchiveUndoRestoringAgent: () => false }));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => null }));
vi.mock("@/stores/workspace-layout-store", () => ({ useWorkspaceLayoutStore: vi.fn() }));
vi.mock("@/components/provider-icons", () => ({ useProviderIcon: () => () => null }));
vi.mock("@/agent-stream/view", () => ({ AgentStreamView: () => null }));
vi.mock("@/components/archived-agent-callout", () => ({ ArchivedAgentCallout: () => null }));
vi.mock("@/components/file-drop/file-drop-zone", () => ({ FileDropZone: () => null }));
vi.mock("@/components/rewind", () => ({ useIsRewinding: () => false }));
vi.mock("@/components/toast-host", () => ({ useToastHost: vi.fn() }));
vi.mock("@/composer", () => ({ Composer: () => null }));
vi.mock("@/composer/dock", () => ({ ComposerDock: () => null }));
vi.mock("@/composer/draft/workspace-tab", () => ({ WorkspaceDraftComposer: () => null }));
vi.mock("@/composer/draft/timeline", () => ({ useDraftTimeline: vi.fn() }));
vi.mock("@/composer/draft/input-draft", () => ({ useAgentInputDraft: vi.fn() }));
vi.mock("@/panels/agent-facts-line", () => ({ useAgentFactsLine: () => null }));
vi.mock("@/panels/agent-tracks", () => ({ AgentTracks: () => null }));
vi.mock("@/subagents/parent", () => ({ useParentAgentId: () => null }));
vi.mock("@/hooks/use-settings", () => ({ useSettings: vi.fn() }));

const context = { serverId: "server-1", workspaceId: "workspace-1", tabId: "tab-1" };
const target = { kind: "agent", agentId: "agent-1" } as const;

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    serverId: context.serverId,
    id: target.agentId,
    workspaceId: context.workspaceId,
    provider: "codex",
    title: "Build dashboard",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastUserMessageAt: null,
    lastActivityAt: new Date(0),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
    ...overrides,
  };
}

function publish(record: Agent) {
  act(() => useSessionStore.getState().setAgents(context.serverId, new Map([[record.id, record]])));
}

function useDescriptor() {
  return agentPanelRegistration.useDescriptor(target, context);
}

beforeEach(() => useSessionStore.getState().initializeSession(context.serverId, null));
afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(context.serverId);
});

describe("agent panel descriptor", () => {
  it("replaces the provisional tab label with the running agent's own title", () => {
    const { result } = renderHook(useDescriptor);
    expect(result.current).toMatchObject({
      label: "",
      tooltip: "Codex agent",
      titleState: "loading",
      statusBucket: null,
    });
    publish(agent({ title: "  Build dashboard  ", status: "running" }));
    expect(result.current).toMatchObject({
      label: "Build dashboard",
      subtitle: "Codex agent",
      tooltip: "Build dashboard",
      titleState: "ready",
      statusBucket: "running",
    });
  });

  it("keeps permission requests ahead of unread failures and clears the badge after review", () => {
    const failed = agent({ status: "error", requiresAttention: true, attentionReason: "error" });
    publish({
      ...failed,
      pendingPermissions: [{ id: "permission-1", provider: "codex", name: "Edit", kind: "tool" }],
    });
    const { result } = renderHook(useDescriptor);
    expect(result.current.statusBucket).toBe("needs_input");
    publish(failed);
    expect(result.current.statusBucket).toBe("failed");
    publish(agent({ requiresAttention: true, attentionReason: "finished" }));
    expect(result.current.statusBucket).toBe("attention");
    publish(agent({ requiresAttention: false, attentionReason: null }));
    expect(result.current.statusBucket).toBe("done");
  });

  it("follows a detail-only agent from an active turn to waiting on agents and background work", () => {
    const record = agent({ waitingOn: 1, title: "Review changes" });
    const store = useSessionStore.getState();
    store.setAgentDetails(context.serverId, new Map([[record.id, record]]));
    const { result } = renderHook(useDescriptor);
    expect(result.current).toMatchObject({
      label: "Review changes",
      statusBucket: "waiting",
      subtitle: "Waiting on agents",
    });
    publish({
      ...record,
      turn: { phase: "open", turnId: "review", startedAt: null, cancellationRequestId: null },
    });
    expect(result.current).toMatchObject({ statusBucket: "running", subtitle: "Codex agent" });
    publish({ ...record, backgroundWork: { count: 2, runningCount: 1 } });
    expect(result.current).toMatchObject({
      statusBucket: "waiting",
      subtitle: "Background work running",
    });
    publish({ ...record, waitingOn: 0, backgroundWork: { count: 1, runningCount: 0 } });
    expect(result.current).toMatchObject({ statusBucket: "done", subtitle: "Codex agent" });
  });
});
