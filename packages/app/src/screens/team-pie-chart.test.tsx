/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Text: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("span", null, children),
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
    React.createElement("div", { "data-testid": testID }, children),
}));

vi.mock("react-native-svg", () => ({
  default: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("svg", null, children),
  Circle: () => null,
  G: ({ children }: { children?: React.ReactNode }) => React.createElement("g", null, children),
}));

vi.mock("react-native-unistyles", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-unistyles")>();
  return {
    ...actual,
    withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) =>
      function TeamPieChartTestTheme(props: Record<string, unknown>) {
        return React.createElement(Component, {
          ...props,
          palette: ["#2563eb"],
          trackColor: "#e4e4e7",
        });
      },
  };
});

vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({
    accessibilityLabel,
    children,
    onPress,
    testID,
  }: {
    accessibilityLabel?: string;
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        "aria-label": accessibilityLabel,
        "data-testid": testID,
        onClick: onPress,
      },
      children,
    ),
}));

import { TeamPieChart } from "./team-pie-chart";

describe("TeamPieChart", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container?.remove();
    container = null;
    vi.unstubAllGlobals();
  });

  it("makes a session legend row actionable", () => {
    const onRowPress = vi.fn();
    act(() => {
      root?.render(
        <TeamPieChart
          title="会话"
          rows={[
            {
              key: "host-a:agent-1",
              label: "对应会话",
              seconds: 60,
              share: 1,
            },
          ]}
          totalSeconds={60}
          onRowPress={onRowPress}
          testID="team-session-pie"
        />,
      );
    });

    const row = container?.querySelector<HTMLButtonElement>(
      '[data-testid="team-pie-row-host-a:agent-1"]',
    );
    expect(row).not.toBeNull();
    expect(row?.getAttribute("aria-label")).toBe("打开会话 对应会话");

    act(() => row?.click());
    expect(onRowPress).toHaveBeenCalledWith(
      expect.objectContaining({ key: "host-a:agent-1", label: "对应会话" }),
    );
  });
});
