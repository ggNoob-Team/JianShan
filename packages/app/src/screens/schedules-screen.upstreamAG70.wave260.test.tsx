// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SchedulesScreen } from "./schedules-screen";
import type {
  AggregateLoadState,
  AggregatedSchedule,
  ScheduleHostWarning,
} from "@/hooks/use-schedules";

const refetch = vi.hoisted(() => vi.fn());
const hosts = vi.hoisted(() => [
  { serverId: "host-a", label: "Host A" },
  { serverId: "host-b", label: "Host B" },
]);
const hostSelection = vi.hoisted(() => ({ current: null as ((host: string) => void) | null }));
const clickHost = () => hostSelection.current?.("host-b");
const runtime = vi.hoisted(() => ({
  subscribeAll: () => () => {},
  getVersion: () => 1,
  getSnapshot: () => ({ hasEverLoadedAgentDirectory: true }),
}));
let focused = true;
let scheduleState: {
  loadState: AggregateLoadState<AggregatedSchedule>;
  hostWarnings: ScheduleHostWarning[];
  isError: boolean;
} = {
  loadState: { status: "loading" },
  hostWarnings: [],
  isError: false,
};

vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});
vi.mock("expo-router/react-navigation", () => ({ useIsFocused: () => focused }));
vi.mock("@/hooks/use-schedules", () => ({
  useSchedules: () => ({ ...scheduleState, refetch, error: null, isRefetching: false }),
}));
vi.mock("@/hooks/use-aggregated-agents", () => ({ useAggregatedAgents: () => ({ agents: [] }) }));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: [] }) }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => hosts,
  getHostRuntimeStore: () => runtime,
}));
vi.mock("@/components/schedules/schedules-table", () => ({
  SchedulesTable: ({
    rows,
    onEditSchedule,
  }: {
    rows: readonly { schedule: { id: string } }[];
    onEditSchedule: (schedule: unknown) => void;
  }) => {
    const buttons = rows.map((row) => ({
      row,
      onClick: () => onEditSchedule(row.schedule),
    }));
    return (
      <div data-testid="schedules-table">
        {buttons.map(({ row, onClick }) => (
          <button key={row.schedule.id} type="button" onClick={onClick}>
            edit-{row.schedule.id}
          </button>
        ))}
      </div>
    );
  },
}));
vi.mock("@/components/schedules/schedule-form-sheet", () => ({
  ScheduleFormSheet: ({
    visible,
    mode,
    serverId,
  }: {
    visible: boolean;
    mode: string;
    serverId?: string;
  }) => (visible ? <div data-testid="schedule-form">{`${mode}:${serverId ?? "all"}`}</div> : null),
}));
vi.mock("@/components/hosts/host-filter", () => ({
  HostFilter: ({ onSelectHost }: { onSelectHost: (host: string) => void }) => {
    hostSelection.current = onSelectHost;
    return (
      <div data-testid="host-filter">
        <button type="button" onClick={clickHost}>
          Host B
        </button>
      </div>
    );
  },
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/segmented-control", () => ({
  SegmentedControl: () => <div data-testid="status-filter" />,
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <div data-testid="loading-spinner" />,
}));
vi.mock("@/components/ui/external-link", () => ({
  ExternalLink: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("@/components/headers/menu-header", () => ({ MenuHeader: () => null }));

function schedule(id: string) {
  return {
    id,
    serverId: "host-a",
    serverName: "Host A",
    name: null,
    prompt: "Run checks",
    cadence: { type: "every" as const, everyMs: 60_000 },
    target: { type: "new-agent" as const, config: { provider: "codex", cwd: "/repo" } },
    status: "active" as const,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    nextRunAt: "2026-01-01T01:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
  };
}

function rerenderScreen() {
  return render(<SchedulesScreen />);
}

afterEach(() => {
  cleanup();
  focused = true;
  scheduleState = { loadState: { status: "loading" }, hostWarnings: [], isError: false };
  refetch.mockReset();
});

it("renders nothing interactive while the route is not focused and shows loading while focused data is pending", () => {
  focused = false;
  const first = rerenderScreen();
  expect(first.container.textContent).toBe("");
  first.unmount();

  focused = true;
  scheduleState = { loadState: { status: "loading" }, hostWarnings: [], isError: false };
  rerenderScreen();
  expect(screen.getByTestId("loading-spinner").getAttribute("data-testid")).toBe("loading-spinner");
});

it("shows a visible load failure and retries into the loaded table", () => {
  scheduleState = { loadState: { status: "loading" }, hostWarnings: [], isError: true };
  const view = rerenderScreen();
  expect(screen.getByTestId("schedules-retry").textContent).toBe("schedules.retry");
  fireEvent.click(screen.getByTestId("schedules-retry"));
  expect(refetch).toHaveBeenCalledTimes(1);

  scheduleState = {
    loadState: { status: "loaded", data: [{ ...schedule("schedule-1") }] },
    hostWarnings: [],
    isError: false,
  };
  view.rerender(<SchedulesScreen />);
  expect(screen.queryByTestId("schedules-retry")).toBeNull();
  expect(screen.getByTestId("schedules-table").getAttribute("data-testid")).toBe("schedules-table");
  expect(screen.getByRole("button", { name: "edit-schedule-1" }).textContent).toBe(
    "edit-schedule-1",
  );
});

it("opens create and edit forms and applies host filtering through public controls", () => {
  scheduleState = {
    loadState: {
      status: "loaded",
      data: [
        { ...schedule("schedule-a"), serverId: "host-a", serverName: "Host A" },
        { ...schedule("schedule-b"), serverId: "host-b", serverName: "Host B" },
      ],
    },
    hostWarnings: [],
    isError: false,
  };
  render(<SchedulesScreen />);

  fireEvent.click(screen.getByTestId("schedules-new"));
  expect(screen.getByTestId("schedule-form").textContent).toBe("create:all");
  fireEvent.click(screen.getByRole("button", { name: "Host B" }));
  expect(screen.getByTestId("host-filter").getAttribute("data-testid")).toBe("host-filter");
  expect(screen.queryByRole("button", { name: "edit-schedule-a" })).toBeNull();
  expect(screen.getByRole("button", { name: "edit-schedule-b" }).textContent).toBe(
    "edit-schedule-b",
  );

  fireEvent.click(screen.getByRole("button", { name: "edit-schedule-b" }));
  expect(screen.getByTestId("schedule-form").textContent).toBe("edit:host-b");
});
