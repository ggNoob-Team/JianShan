/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type {
  DreamDirectionSnapshot,
  DreamDirectionNode,
} from "@getpaseo/protocol/dream-evolution";
import type { ZoomableViewportProps } from "@/components/zoomable-viewport/types";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { DreamDirectionEvolutionPanel } from "./dream-direction-evolution-panel";

const state = vi.hoisted(() => ({
  supported: false,
  client: {
    getDreamDirectionEvolution: vi.fn<DaemonClient["getDreamDirectionEvolution"]>(),
    forkDreamEvolution: vi.fn<DaemonClient["forkDreamEvolution"]>(),
  },
  forkSupported: true,
}));

vi.mock("@/panels/pane-context", () => ({
  usePaneContext: () => ({
    workspace: { serverId: "server-1", workspaceId: "workspace-1" },
    target: { kind: "dream_evolution", agentId: "agent-1" },
  }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_id: string, feature: string) =>
    feature === "dreamEvolutionDirection" ? state.supported : state.forkSupported,
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => state.client }));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspace: () => ({ projectDisplayName: "Project" }),
}));
vi.mock("@/components/ui/pane-content-toolbar", () => ({
  ToolbarButton: ({
    label,
    onPress,
    testID,
  }: {
    label: string;
    onPress: () => void;
    testID: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("@/components/zoomable-viewport", () => ({
  ZoomableViewport: ({ children, testID, renderOverlay, contentSize }: ZoomableViewportProps) => (
    <div data-testid={testID}>
      {renderOverlay?.({
        transform: { scale: 1, x: 0, y: 0 },
        viewport: { width: 960, height: 640 },
        fittedContent: contentSize,
      })}
      {children}
    </div>
  ),
}));
vi.mock("react-native-svg", async (importOriginal) => {
  function Group({ children }: { children: ReactNode }) {
    return children;
  }
  return {
    ...(await importOriginal<typeof import("react-native-svg")>()),
    default: Group,
    G: Group,
  };
});
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    header,
    footer,
    children,
  }: {
    visible: boolean;
    header: { title: string; subtitle: ReactNode };
    footer: ReactNode;
    children: ReactNode;
  }) =>
    visible ? (
      <div role="dialog" aria-label={header.title}>
        {header.subtitle}
        {children}
        {footer}
      </div>
    ) : null,
}));

void testI18n;

const at = "2026-12-28T08:00:00Z";
function branch(id: string, round: number, parent = ""): DreamDirectionNode {
  return {
    node_id: id,
    parent_node_id: parent,
    branch_id: `branch-${id}`,
    semantic_type: "correction",
    type_label: "Correction",
    title: `Plan ${id}`,
    statement: `Improve ${id}`,
    rationale: `Reason for ${id}`,
    status: "active",
    confidence: 0.8,
    session_refs: [],
    source_record_ids: [`step-${id}`],
    evidence: [],
    next_action: `Continue ${id}`,
    source: "inferred",
    node_unit: "direction_branch",
    direction: `Explore ${id}`,
    direction_source: "agent",
    first_round: round,
    last_round: round,
    round_count: 1,
    run_count: 1,
    evidence_count: 1,
    last_decision: "continue",
    progress_nodes: [
      {
        record_id: `step-${id}`,
        round_id: `round-${round}`,
        round,
        phase: "judged",
        source: "judge",
        summary: `Validated ${id}`,
        direction: `Explore ${id}`,
        goal_gap: `Gap ${id}`,
        progress: "improved",
        decision: "continue",
        evidence: [`Log ${id}`],
        next_action: `Review ${id}`,
        blocked_reason: "",
        run_id: `run-${round}`,
        occurred_at: at,
      },
    ],
    events: [],
    revision: 1,
    created_at: at,
    updated_at: at,
    forkable: true,
    fork_error: "",
  };
}
function page(nodes: DreamDirectionNode[], index = 0, hasOlder = false): DreamDirectionSnapshot {
  return {
    mode: "semantic",
    granularity: "direction_branch",
    task: {
      id: "dream-1",
      title: "Harden recovery",
      goal: "No loss",
      direction: "Check restore",
      status: "running",
      current_round: 4,
      updated_at: at,
    },
    nodes,
    context_nodes: [],
    edges: nodes
      .filter((node) => node.parent_node_id)
      .map((node) => ({
        from_node_id: node.parent_node_id,
        to_node_id: node.node_id,
        relation: "branches_from",
      })),
    pagination: {
      page: index,
      page_size: 200,
      total_nodes: hasOlder || index > 0 ? 2 : nodes.length,
      total_pages: hasOlder || index > 0 ? 2 : 1,
      start: index,
      end: index + nodes.length,
      has_older: hasOlder,
      has_newer: index > 0,
    },
    summary: {
      node_count: nodes.length,
      curated_count: 0,
      inferred_count: nodes.length,
      by_type: { correction: nodes.length },
      by_status: { active: nodes.length },
    },
    curator: {
      agent_id: "",
      last_error: "",
      last_curated_at: null,
      direction_mode_started_at: null,
    },
    generated_at: at,
  };
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, gcTime: Infinity } },
});
function mountPanel() {
  return render(
    <QueryClientProvider client={queryClient}>
      <DreamDirectionEvolutionPanel />
    </QueryClientProvider>,
  );
}

class LayoutObserver {
  constructor(private readonly notify: (entries: { target: Element }[]) => void) {}
  observe(target: Element) {
    this.notify([{ target }]);
  }
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  state.supported = false;
  state.forkSupported = true;
  state.client.getDreamDirectionEvolution.mockReset();
  state.client.forkDreamEvolution.mockReset();
  vi.stubGlobal("React", React);
  vi.stubGlobal("ResizeObserver", LayoutObserver);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(960);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(640);
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Dream evolution panel recovery states", () => {
  it("shows an explicit unsupported-host state", () => {
    mountPanel();

    expect(screen.getByText("Update this host to view Dream evolution.")).not.toBeNull();
    expect(screen.queryByTestId("dream-direction-refresh")).toBeNull();
  });

  it("shows the load failure and retries through the visible action", async () => {
    state.supported = true;
    state.client.getDreamDirectionEvolution
      .mockResolvedValueOnce({ error: "snapshot unavailable", snapshot: null })
      .mockResolvedValueOnce({ error: null, snapshot: page([branch("alpha", 1)]) });
    mountPanel();
    expect(screen.getByText("Loading evolution…").textContent).toBe("Loading evolution…");
    expect(await screen.findByText("Could not load the evolution graph.")).not.toBeNull();
    expect(screen.getByText("snapshot unavailable")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Reason for alpha")).not.toBeNull();
    expect(screen.queryByText("snapshot unavailable")).toBeNull();
    expect(state.client.getDreamDirectionEvolution).toHaveBeenCalledTimes(2);
  });

  it("merges paginated branches, selects a round and retains the detail selection across collapse", async () => {
    state.supported = true;
    const root = branch("root", 1);
    const leaf = branch("leaf", 2, "root");
    state.client.getDreamDirectionEvolution
      .mockResolvedValueOnce({ error: null, snapshot: page([leaf], 0, true) })
      .mockResolvedValueOnce({ error: null, snapshot: page([root], 1) });
    mountPanel();
    await screen.findByText("2 directions");
    const request = {
      workspaceId: "workspace-1",
      agentId: "agent-1",
      includeInferred: true,
      pageSize: 200,
    };
    expect(state.client.getDreamDirectionEvolution.mock.calls).toEqual([
      [{ ...request, page: 0 }],
      [{ ...request, page: 1 }],
    ]);
    fireEvent.click(
      await screen.findByRole("button", { name: "Direction Plan leaf: Explore leaf" }),
    );
    expect(screen.getByText("Reason for leaf").textContent).toBe("Reason for leaf");
    fireEvent.click(screen.getByTestId("dream-direction-detail-round-tep-leaf-toggle"));
    expect(
      screen.getByTestId("dream-direction-detail-round-tep-leaf-content").textContent,
    ).toContain("Log leaf");
    fireEvent.click(screen.getByTestId("dream-direction-expand-root"));
    expect(screen.queryByText("Reason for leaf")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Round 1: Validated root" }));
    expect(screen.getByText("• Log root").textContent).toBe("• Log root");
    expect(screen.getByText("Gap root").textContent).toBe("Gap root");
    fireEvent.click(screen.getByRole("button", { name: "Collapse details" }));
    expect(screen.queryByText("Gap root")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand details" }));
    expect(screen.getByText("Gap root").textContent).toBe("Gap root");
    fireEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(screen.queryByRole("button", { name: "Round 1: Validated root" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(screen.getAllByRole("button", { name: /^Round [12]: Validated/ })).toHaveLength(2);
    fireEvent.click(screen.getByTestId("dream-direction-expand-root"));
    expect(screen.queryByRole("button", { name: "Round 1: Validated root" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Round 2: Validated leaf" }).getAttribute("aria-label"),
    ).toBe("Round 2: Validated leaf");
  });

  it("keeps a failed restart editable, submits the selected node once per attempt and refreshes after success", async () => {
    state.supported = true;
    state.client.getDreamDirectionEvolution
      .mockResolvedValueOnce({
        error: null,
        snapshot: page([branch("root", 1), branch("leaf", 2, "root")]),
      })
      .mockResolvedValueOnce({ error: null, snapshot: page([branch("new", 3)]) });
    const retry = Promise.withResolvers<Awaited<ReturnType<DaemonClient["forkDreamEvolution"]>>>();
    state.client.forkDreamEvolution
      .mockResolvedValueOnce({ fork: null, error: "Anchor unavailable" })
      .mockReturnValueOnce(retry.promise);
    mountPanel();
    fireEvent.click(await screen.findByTestId("dream-direction-node-root"));
    fireEvent.click(screen.getByTestId("dream-direction-fork-open"));
    expect(screen.getByRole("dialog").textContent).toContain(
      "Restart the current Agent from “Plan root”",
    );
    const input = screen.getByRole("textbox");
    const submit = screen.getByTestId("dream-direction-fork-submit");
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.click(submit);
    expect(state.client.forkDreamEvolution).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "  Retest restore  " } });
    fireEvent.click(submit);
    await screen.findByText("Anchor unavailable");
    expect(state.client.getDreamDirectionEvolution).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: "  Use new evidence  " } });
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(screen.queryByText("Anchor unavailable")).toBeNull();
    const target = { workspaceId: "workspace-1", agentId: "agent-1", directionNodeId: "root" };
    expect(state.client.forkDreamEvolution.mock.calls).toEqual([
      [{ ...target, direction: "Retest restore" }],
      [{ ...target, direction: "Use new evidence" }],
    ]);
    retry.resolve({
      error: null,
      fork: {
        source_node_id: "root",
        branch_id: "branch-new",
        old_agent_id: "agent-1",
        new_agent_id: "agent-2",
        status: "running",
      },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findByText("Reason for new");
    expect(screen.queryByText("Reason for root")).toBeNull();
    expect(state.client.getDreamDirectionEvolution).toHaveBeenCalledTimes(2);
  });
});
