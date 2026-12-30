/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { ScheduleRow } from "./schedule-row";

vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: (values: { web?: unknown; default?: unknown }) => values.web ?? values.default,
  },
  Pressable: ({
    accessibilityLabel,
    children,
    disabled,
    testID,
  }: {
    accessibilityLabel?: string;
    children?: ReactNode;
    disabled?: boolean;
    testID?: string;
  }) => (
    <div
      role="button"
      aria-label={accessibilityLabel}
      data-testid={testID}
      aria-disabled={disabled}
    >
      {children}
    </div>
  ),
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) =>
      typeof factory === "function"
        ? {
            providerIcon: { color: "#888" },
            row: {},
            rowContainer: {},
            rowHovered: {},
            rowPressed: {},
            main: {},
            leading: {},
            textGroup: {},
            target: {},
            trailing: {},
            kebabTrigger: {},
          }
        : factory,
  },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));

vi.mock("lucide-react-native", () => {
  const Icon = () => <span />;
  return {
    MoreVertical: Icon,
    Pause: Icon,
    Pencil: Icon,
    Play: Icon,
    RotateCw: Icon,
    Trash2: Icon,
  };
});

vi.mock("@/components/ui/status-badge", () => ({
  StatusBadge: ({ label }: { label: string }) => <span data-testid="status-badge">{label}</span>,
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    disabled,
    onSelect,
    pendingLabel,
    status,
    testID,
  }: {
    children?: ReactNode;
    disabled?: boolean;
    onSelect?: () => void;
    pendingLabel?: string;
    status?: string;
    testID?: string;
  }) => (
    <button
      type="button"
      data-testid={testID}
      disabled={disabled}
      onClick={onSelect}
      aria-label={status === "pending" ? pendingLabel : undefined}
    >
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuTrigger: ({
    accessibilityLabel,
    children,
    testID,
  }: {
    accessibilityLabel?: string;
    children?: ReactNode | ((input: { hovered: boolean }) => ReactNode);
    testID?: string;
  }) => (
    <button type="button" aria-label={accessibilityLabel} data-testid={testID}>
      {typeof children === "function" ? children({ hovered: false }) : children}
    </button>
  ),
}));

vi.mock("@/components/provider-icons", () => ({
  useProviderIcon: () => () => <span data-testid="provider-icon" />,
}));
vi.mock("@/constants/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/platform")>();
  return { ...actual, isNative: false };
});
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/styles/settings", () => ({
  settingsStyles: {
    card: {},
    row: {},
    rowBorder: {},
    rowHint: {},
    rowTitle: {},
  },
}));
vi.mock("@/hooks/use-time-ago", () => ({ useTimeAgo: () => "recently" }));

function makeSchedule(overrides: Partial<ScheduleSummary> = {}): ScheduleSummary {
  return {
    id: "schedule-1",
    name: "Nightly review",
    prompt: "Review the queue",
    cadence: { type: "every", everyMs: 60_000 },
    target: { type: "new-agent", config: { provider: "codex", cwd: "/repo" } },
    status: "active",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    nextRunAt: "2026-07-02T01:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    ...overrides,
  };
}

describe("ScheduleRow lane V70f management", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders the target and state, delegates edit, and triggers pause/run management actions", () => {
    const onEdit = vi.fn();
    const onPause = vi.fn();
    const onRunNow = vi.fn();
    render(
      <ScheduleRow
        serverId="host-a"
        schedule={makeSchedule()}
        targetLabel="Project Alpha"
        provider="codex"
        state="active"
        serverName="Host A"
        singleHost={false}
        isFirst
        onEdit={onEdit}
        onPause={onPause}
        onResume={vi.fn()}
        onRunNow={onRunNow}
        onDelete={vi.fn()}
      />,
    );

    expect(screen.getByText("Nightly review").textContent).toBe("Nightly review");
    expect(screen.getByText("Project Alpha").textContent).toBe("Project Alpha");
    expect(screen.getByTestId("status-badge").textContent).toBe("Active");
    fireEvent.click(screen.getByTestId("schedule-menu-edit-schedule-1"));
    fireEvent.click(screen.getByTestId("schedule-menu-pause-schedule-1"));
    fireEvent.click(screen.getByTestId("schedule-menu-run-schedule-1"));

    expect(onEdit).toHaveBeenCalledOnce();
    expect(onPause).toHaveBeenCalledOnce();
    expect(onRunNow).toHaveBeenCalledOnce();
  });

  it("shows resume for paused schedules and delegates destructive deletion", () => {
    const onResume = vi.fn();
    const onDelete = vi.fn();
    render(
      <ScheduleRow
        serverId="host-a"
        schedule={makeSchedule({ status: "paused", pausedAt: "2026-07-01T01:00:00.000Z" })}
        targetLabel="Project Alpha"
        provider="codex"
        state="paused"
        serverName="Host A"
        singleHost
        isFirst
        onEdit={vi.fn()}
        onPause={vi.fn()}
        onResume={onResume}
        onRunNow={vi.fn()}
        onDelete={onDelete}
      />,
    );

    fireEvent.click(screen.getByTestId("schedule-menu-resume-schedule-1"));
    fireEvent.click(screen.getByTestId("schedule-menu-delete-schedule-1"));

    expect(onDelete).toHaveBeenCalledOnce();
    expect(onResume).toHaveBeenCalledOnce();
  });
});
