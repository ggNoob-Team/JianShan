// @vitest-environment jsdom

import type { DreamEvolutionSnapshot } from "@getpaseo/protocol/dream-evolution";
import React, { useCallback, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface QueryFixture {
  data: DreamEvolutionSnapshot | null;
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  error: Error | null;
  refetch: ReturnType<typeof vi.fn>;
}

interface TestFixtures {
  query: QueryFixture;
  t: (key: string, options?: Record<string, unknown>) => string;
}

const fixtures = vi.hoisted<TestFixtures>(() => ({
  query: {
    data: null,
    isPending: false,
    isError: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  },
  t: (key: string, options?: Record<string, unknown>) => {
    if (!options) return key;
    return `${key}:${Object.entries(options)
      .map(([name, value]) => `${name}=${String(value)}`)
      .join(",")}`;
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: fixtures.t, i18n: { language: "en" } }),
}));
vi.mock("react-native", () => ({
  ActivityIndicator: () => <span data-testid="activity-indicator" />,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("react-native-unistyles", () => {
  const theme = {
    colors: {
      surface0: "#000",
      surface1: "#111",
      surface2: "#222",
      border: "#333",
      foreground: "#fff",
      foregroundMuted: "#aaa",
      foregroundExtraMuted: "#777",
      accent: "#0ff",
      statusSuccess: "#0f0",
      statusWarning: "#ff0",
      statusDanger: "#f00",
    },
    spacing: {},
    fontSize: {},
    fontWeight: {},
    borderRadius: { full: 999 },
  };
  return {
    StyleSheet: {
      create: (value: unknown) => (typeof value === "function" ? value(theme) : value),
    },
    withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) =>
      function StyledComponent(props: Record<string, unknown>) {
        const uniProps = props.uniProps;
        const mapped = typeof uniProps === "function" ? uniProps(theme) : {};
        return <Component {...props} {...mapped} />;
      },
  };
});
vi.mock("lucide-react-native", () => {
  const Icon = () => <span />;
  return {
    AlertTriangle: Icon,
    ChevronLeft: Icon,
    ChevronRight: Icon,
    CircleDot: Icon,
    GitBranch: Icon,
    RefreshCw: Icon,
    Sparkles: Icon,
  };
});
vi.mock("react-native-svg", () => ({
  Circle: () => null,
  Defs: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  G: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Marker: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Path: () => null,
  Rect: () => null,
  Text: () => null,
  TSpan: () => null,
  default: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/status-badge", () => ({
  StatusBadge: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: ({
    value,
    onValueChange,
    testID,
  }: {
    value: boolean;
    onValueChange: (value: boolean) => void;
    testID?: string;
  }) => {
    const handleClick = useCallback(() => onValueChange(!value), [onValueChange, value]);
    return (
      <button type="button" data-testid={testID} aria-pressed={value} onClick={handleClick}>
        {String(value)}
      </button>
    );
  },
}));
vi.mock("@/components/zoomable-viewport", () => ({
  ZoomableViewport: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("@/components/ui/canvas-press-target", () => ({ CanvasPressTarget: () => null }));
vi.mock("@/data/query", () => ({ useFetchQuery: () => fixtures.query }));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) => feature === "dreamEvolution",
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => null }));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspace: () => ({ projectDisplayName: "Paseo" }),
}));
vi.mock("@/panels/pane-context", () => ({
  usePaneContext: () => ({
    workspace: { serverId: "server-1", workspaceId: "workspace-1" },
    target: { kind: "dream_evolution", agentId: "agent-1" },
  }),
}));
vi.mock("@/panels/dream-direction-evolution-panel", () => ({
  DreamDirectionEvolutionPanel: () => <div data-testid="direction-panel" />,
}));
vi.mock("@/panels/panel-registry", () => ({
  definePanel: (_kind: string, implementation: { component: React.ComponentType }) =>
    implementation,
}));

import { dreamEvolutionPanelRegistration } from "./dream-evolution-panel";

const sampleSnapshot: DreamEvolutionSnapshot = {
  task: {
    id: "dream-1",
    title: "Release recovery",
    goal: "Keep the release aligned",
    direction: "Ship safely",
    status: "running",
    current_round: 2,
    updated_at: "2026-12-28T08:00:00.000Z",
  },
  nodes: [],
  context_nodes: [],
  edges: [],
  pagination: {
    page: 0,
    page_size: 24,
    total_nodes: 0,
    total_pages: 1,
    start: 0,
    end: 0,
    has_older: false,
    has_newer: false,
  },
  generated_at: "2026-12-28T08:00:00.000Z",
};

describe("dream evolution panel user recovery flows", () => {
  beforeEach(() => {
    cleanup();
  });

  afterEach(() => {
    cleanup();
    fixtures.query.data = null;
    fixtures.query.isPending = false;
    fixtures.query.isError = false;
    fixtures.query.isFetching = false;
    fixtures.query.error = null;
    fixtures.query.refetch.mockClear();
  });

  it("shows loading, then recovers into the empty state after data arrives", () => {
    fixtures.query.isPending = true;
    const { rerender } = render(<dreamEvolutionPanelRegistration.component />);
    expect(screen.getByText("dreamEvolution.loading").textContent).toBe("dreamEvolution.loading");

    fixtures.query.isPending = false;
    fixtures.query.data = sampleSnapshot;
    rerender(<dreamEvolutionPanelRegistration.component />);

    expect(screen.getAllByText("Release recovery").map((node) => node.textContent)).toEqual([
      "Release recovery",
      "Release recovery",
    ]);
    expect(screen.getByTestId("dream-evolution-graph").getAttribute("data-testid")).toBe(
      "dream-evolution-graph",
    );
    expect(screen.getByTestId("dream-evolution-refresh").getAttribute("data-testid")).toBe(
      "dream-evolution-refresh",
    );
  });

  it("keeps an actionable retry visible after a query failure", () => {
    fixtures.query.isError = true;
    fixtures.query.error = new Error("offline host");
    render(<dreamEvolutionPanelRegistration.component />);

    expect(screen.getByText("dreamEvolution.loadFailed").textContent).toBe(
      "dreamEvolution.loadFailed",
    );
    expect(screen.getByText("offline host").textContent).toBe("offline host");
    fireEvent.click(screen.getByText("dreamEvolution.retry"));
    expect(fixtures.query.refetch).toHaveBeenCalledTimes(1);
  });

  it("refreshes and toggles heartbeat inclusion through the real panel controls", () => {
    fixtures.query.data = sampleSnapshot;
    render(<dreamEvolutionPanelRegistration.component />);

    fireEvent.click(screen.getByTestId("dream-evolution-refresh"));
    fireEvent.click(screen.getByTestId("dream-evolution-heartbeats"));

    expect(fixtures.query.refetch).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("dream-evolution-heartbeats").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });
});
