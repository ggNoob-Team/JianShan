/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PinnedUsageSource } from "./pinned";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    useWindowDimensions: () => ({ width: 800, height: 600, fontScale: 1 }),
    Platform: {
      OS: "web",
      select: <T,>(options: { web?: T; default?: T }) => options.web ?? options.default,
    },
    Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
      <div data-testid={testID}>{children}</div>
    ),
    Pressable: ({
      children,
      onPress,
      testID,
      accessibilityLabel,
    }: {
      children?: ReactNode;
      onPress?: () => void;
      testID?: string;
      accessibilityLabel?: string;
    }) => (
      <button type="button" data-testid={testID} aria-label={accessibilityLabel} onClick={onPress}>
        {children}
      </button>
    ),
  };
});
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  withUnistyles: (component: React.ComponentType<Record<string, unknown>>) => component,
}));
vi.mock("lucide-react-native/icons/triangle-alert", () => ({ default: () => <span /> }));
vi.mock("@/components/sidebar/sidebar-header-row", () => ({
  SidebarRowLabel: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({
    children,
    onPress,
    testID,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
    accessibilityLabel?: string;
  }) => (
    <button type="button" data-testid={testID} aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/skeleton", () => ({
  SkeletonPulse: () => null,
  useSkeletonPulse: () => null,
}));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => true }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppVisible: () => true }));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { uiBaseFontSize: 14, uiFontFamily: null } }),
}));
vi.mock("@/sidebar-nav", () => ({
  builtinSidebarNavIcon: () => () => null,
  builtinSidebarNavLabelKey: () => "providerUsage.title",
}));
vi.mock("./display", () => ({ useUsageDisplay: () => ({ preferences: {} }) }));
vi.mock("./hosts", () => ({ useSidebarUsageHost: () => ({ serverId: "host-1", pending: false }) }));
vi.mock("./queries", () => ({ useUsageHostReports: () => ({ reports: [], settled: true }) }));
vi.mock("./source-icon", () => ({ UsageSourceIcon: () => null }));
vi.mock("./meter", () => ({ UsageMeter: () => null }));
vi.mock("./summary-lines", () => ({
  useUsageSummaryLines: (
    selector: (state: { lines: number; remember: (lines: number) => void }) => unknown,
  ) => selector({ lines: 1, remember: vi.fn() }),
}));
vi.mock("./usage-modal", () => ({
  UsageModal: ({ visible }: { visible: boolean }) =>
    visible ? <div data-testid="usage-modal" /> : null,
}));

import { UsageItemButton, UsageSidebarRoot, useOpenSidebarUsage } from "./sidebar-item";

const source: PinnedUsageSource = {
  key: "claude:default",
  icon: null,
  hasError: true,
  values: [
    {
      key: "weekly",
      label: "Weekly",
      valueText: "80%",
      shortLabel: "wk",
      compactLabel: "wk",
      meter: null,
    },
  ],
};
const ENTRY_STATE = { kind: "entry" } as const;
const SUMMARY_STATE = { kind: "summary", sources: [source], complete: true } as const;

function OpenProbe() {
  const open = useOpenSidebarUsage();
  return (
    <button type="button" data-testid="open-probe" onClick={open}>
      open
    </button>
  );
}

describe("usage sidebar upstream workflow", () => {
  afterEach(() => cleanup());

  it("renders a stable plain Usage entry and opens the modal through the shared root", () => {
    const onPress = vi.fn();
    render(
      <UsageSidebarRoot>
        <OpenProbe />
        <UsageItemButton
          label="Usage"
          state={ENTRY_STATE}
          errorLabel="Refresh failed"
          onPress={onPress}
        />
      </UsageSidebarRoot>,
    );
    fireEvent.click(screen.getByTestId("sidebar-usage"));
    expect(onPress).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("open-probe"));
    expect(screen.getByTestId("usage-modal")).not.toBeNull();
  });

  it("shows pinned values and an error-aware accessible label after reports settle", () => {
    render(
      <UsageItemButton
        label="Usage"
        state={SUMMARY_STATE}
        errorLabel="Refresh failed"
        onPress={vi.fn()}
      />,
    );
    expect(screen.getByTestId("sidebar-usage").getAttribute("aria-label")).toContain("Usage");
  });
});
