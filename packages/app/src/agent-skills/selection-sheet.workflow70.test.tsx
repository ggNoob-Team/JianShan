/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSkillSelection, AgentSkillsSaveResult } from "@getpaseo/protocol/messages";
import { SkillSelectionSheet } from "./selection-sheet";

const { confirmDialogMock } = vi.hoisted(() => ({
  confirmDialogMock: vi.fn(),
}));

vi.mock("react-native", async () => {
  const ReactModule = await vi.importActual<typeof import("react")>("react");
  interface NativeProps {
    children?: React.ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityState?: { checked?: boolean; disabled?: boolean };
    disabled?: boolean;
    onPress?: () => void;
    onValueChange?: (value: boolean) => void;
    value?: boolean;
    [key: string]: unknown;
    input?: unknown;
  }
  const primitive =
    (tag: "div" | "span" | "button" | "input") =>
    ({
      children,
      testID,
      accessibilityLabel,
      accessibilityRole,
      accessibilityState,
      disabled,
      onPress,
      onValueChange,
      value,
      style: _style,
      ...rest
    }: NativeProps) =>
      ReactModule.createElement(
        tag,
        {
          ...rest,
          "data-testid": testID,
          "aria-label": accessibilityLabel,
          role: accessibilityRole,
          "aria-checked": accessibilityState?.checked ?? value,
          "aria-disabled": disabled ? "true" : undefined,
          disabled: tag === "button" ? disabled : undefined,
          onClick: disabled
            ? undefined
            : () => {
                onPress?.();
                if (onValueChange && value !== undefined) onValueChange(!value);
              },
        },
        children,
      );

  return {
    Platform: {
      OS: "web",
      select: <T,>(values: { web?: T; default?: T }) => values.web ?? values.default,
    },
    StyleSheet: { create: (styles: unknown) => styles, flatten: (style: unknown) => style },
    UIManager: { getViewManagerConfig: () => null },
    I18nManager: { isRTL: false },
    NativeModules: {},
    Dimensions: { get: () => ({ width: 1024, height: 768 }) },
    Animated: {
      Value: class Value {
        constructor(public value: unknown) {}
      },
      View: primitive("div"),
      Text: primitive("span"),
      createAnimatedComponent: (component: unknown) => component,
    },
    View: primitive("div"),
    Text: primitive("span"),
    TextInput: primitive("input"),
    Image: primitive("div"),
    ScrollView: primitive("div"),
    Pressable: primitive("button"),
    TouchableNativeFeedback: primitive("button"),
    Switch: primitive("button"),
    FlatList: ({
      data,
      renderItem,
    }: {
      data: readonly unknown[];
      renderItem: (input: { item: unknown; index: number }) => React.ReactNode;
    }) =>
      ReactModule.createElement(
        "div",
        null,
        data.map((item, index) =>
          ReactModule.createElement(
            ReactModule.Fragment,
            { key: index },
            renderItem({ item, index }),
          ),
        ),
      ),
  };
});

vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("react-native-reanimated", () => ({
  default: { createAnimatedComponent: (component: unknown) => component },
  ReduceMotion: { System: "system" },
  Easing: { linear: (value: number) => value, bezier: () => (value: number) => value },
  View: "div",
  createAnimatedComponent: (component: unknown) => component,
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value }),
  makeMutable: (value: unknown) => ({ value }),
  Value: class Value {
    constructor(public value: unknown) {}
    setValue(next: unknown) {
      this.value = next;
    }
  },
  Keyframe: class Keyframe {
    duration(_milliseconds: number) {
      return this;
    }
  },
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) =>
      typeof factory === "function"
        ? (factory as (theme: Record<string, unknown>) => unknown)({
            spacing: { 2: 8, 3: 12, 4: 16 },
            borderRadius: { sm: 4 },
            borderWidth: { 1: 1 },
            colors: {
              accent: "#08f",
              accentForeground: "#fff",
              border: "#555",
              borderAccent: "#08f",
              surface: "#111",
              surface2: "#222",
              foreground: "#fff",
              foregroundMuted: "#aaa",
              syntax: {
                keyword: "#f00",
                comment: "#888",
                string: "#0f0",
                number: "#00f",
                function: "#f0f",
                type: "#ff0",
                operator: "#fff",
                variable: "#aaa",
              },
              palette: {
                red: { 300: "#f00" },
                blue: { 400: "#00f" },
                purple: { 500: "#f0f" },
                yellow: { 400: "#ff0" },
                amber: { 500: "#fa0" },
                green: { 400: "#0f0", 500: "#0f0" },
              },
            },
            opacity: { 50: 0.5 },
            fontSize: { base: 16, sm: 12 },
            fontWeight: { normal: "400" },
            fontFamily: { mono: "monospace" },
            iconSize: { md: 16, sm: 14 },
            shadow: { md: {} },
          })
        : factory,
  },
  withUnistyles: (Component: unknown) => Component,
}));

vi.mock("lucide-react-native", () => ({
  Check: () => React.createElement("span", { "data-testid": "checked-icon" }),
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("@/styles/settings", () => ({
  settingsStyles: {
    card: {},
    row: {},
    rowContent: {},
    rowTitle: {},
    rowHint: {},
    rowBorder: {},
    rowError: {},
  },
}));

vi.mock("@/components/settings", async () => {
  const ReactModule = await vi.importActual<typeof import("react")>("react");
  return {
    SettingsCard: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
      ReactModule.createElement("div", { "data-testid": testID }, children),
    SettingsRow: ({
      children,
      label,
      hint,
    }: {
      children?: React.ReactNode;
      label?: string;
      hint?: string;
    }) =>
      ReactModule.createElement(
        "div",
        null,
        label ? ReactModule.createElement("span", null, label) : null,
        hint ? ReactModule.createElement("span", null, hint) : null,
        children,
      ),
    SettingsSection: ({ children, title }: { children?: React.ReactNode; title: string }) =>
      ReactModule.createElement(
        "section",
        null,
        ReactModule.createElement("h2", null, title),
        children,
      ),
  };
});

vi.mock("@/components/settings/headings/settings-section", async () => {
  const ReactModule = await vi.importActual<typeof import("react")>("react");
  return {
    SettingsSection: ({ children, title }: { children?: React.ReactNode; title: string }) =>
      ReactModule.createElement(
        "section",
        null,
        ReactModule.createElement("h2", null, title),
        children,
      ),
  };
});

vi.mock("@/components/adaptive-modal-sheet", async () => {
  const ReactModule = await vi.importActual<typeof import("react")>("react");
  return {
    AdaptiveModalSheet: ({
      children,
      footer,
      visible,
      testID,
    }: {
      children?: React.ReactNode;
      footer?: React.ReactNode;
      visible: boolean;
      testID?: string;
    }) =>
      visible
        ? ReactModule.createElement("div", { "data-testid": testID }, children, footer)
        : null,
  };
});

vi.mock("@/components/ui/button", async () => {
  const ReactModule = await vi.importActual<typeof import("react")>("react");
  return {
    Button: ({
      children,
      disabled,
      onPress,
      testID,
    }: {
      children?: React.ReactNode;
      disabled?: boolean;
      onPress?: () => void;
      testID?: string;
    }) =>
      ReactModule.createElement(
        "button",
        {
          type: "button",
          "data-testid": testID,
          disabled,
          onClick: disabled ? undefined : onPress,
        },
        children,
      ),
  };
});

vi.mock("@/components/ui/switch", async () => {
  const ReactModule = await vi.importActual<typeof import("react")>("react");
  return {
    Switch: ({
      accessibilityLabel,
      disabled,
      onValueChange,
      testID,
      value,
    }: {
      accessibilityLabel?: string;
      disabled?: boolean;
      onValueChange?: (next: boolean) => void;
      testID?: string;
      value: boolean;
    }) =>
      ReactModule.createElement("button", {
        type: "button",
        "aria-label": accessibilityLabel,
        "aria-checked": value,
        "data-testid": testID,
        disabled,
        role: "switch",
        onClick: disabled ? undefined : () => onValueChange?.(!value),
      }),
  };
});

vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: confirmDialogMock,
}));

function status(
  selection: AgentSkillSelection,
  confirmationRequired: AgentSkillsSaveResult["confirmationRequired"],
): AgentSkillsSaveResult {
  return {
    state: "up-to-date",
    ops: [],
    available: ["beta", "alpha"],
    installed: selection.mode === "all" ? ["beta", "alpha"] : selection.skills,
    selection,
    confirmationRequired,
  };
}

const ALL_SELECTION: AgentSkillSelection = { mode: "all" };
const CUSTOM_ALPHA_SELECTION: AgentSkillSelection = { mode: "custom", skills: ["alpha"] };
const ALL_AVAILABLE = ["beta", "alpha"] as const;
const ALPHA_BETA_AVAILABLE = ["alpha", "beta"] as const;

describe("SkillSelectionSheet workflow", () => {
  beforeEach(() => {
    confirmDialogMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("turns all-skills off into a sorted custom draft and saves the edited selection", async () => {
    const onSave = vi.fn(async (selection: AgentSkillSelection) => status(selection, null));
    const onClose = vi.fn();

    render(
      <SkillSelectionSheet
        visible
        available={ALL_AVAILABLE}
        selection={ALL_SELECTION}
        isSaving={false}
        onSave={onSave}
        onClose={onClose}
      />,
    );

    expect(
      screen
        .getByRole("switch", { name: "settings.host.skills.chooseAll" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getByRole("switch", { name: "beta" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("switch", { name: "alpha" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByRole("switch", { name: "settings.host.skills.chooseAll" }));
    fireEvent.click(screen.getByRole("switch", { name: "beta" }));

    expect(
      screen
        .getByRole("switch", { name: "settings.host.skills.chooseAll" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.getByRole("switch", { name: "beta" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("switch", { name: "alpha" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByTestId("skill-selection-save"));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0]).toEqual([{ mode: "custom", skills: ["alpha"] }]);
  });

  it("keeps the sheet actionable after a repeated removal conflict and recovers on retry", async () => {
    const onSave = vi
      .fn<
        (
          selection: AgentSkillSelection,
          confirmedRemovals?: readonly string[],
        ) => Promise<AgentSkillsSaveResult>
      >()
      .mockResolvedValueOnce(status({ mode: "custom", skills: ["alpha"] }, { removals: ["beta"] }))
      .mockResolvedValueOnce(status({ mode: "custom", skills: ["alpha"] }, { removals: ["gamma"] }))
      .mockResolvedValueOnce(status({ mode: "custom", skills: ["alpha"] }, null));
    const onClose = vi.fn();
    confirmDialogMock.mockResolvedValue(true);

    render(
      <SkillSelectionSheet
        visible
        available={ALPHA_BETA_AVAILABLE}
        selection={CUSTOM_ALPHA_SELECTION}
        isSaving={false}
        onSave={onSave}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByTestId("skill-selection-save"));

    await waitFor(() =>
      expect(screen.queryByText("settings.host.skills.saveFailed")).not.toBeNull(),
    );
    expect(onSave.mock.calls[0]).toEqual([{ mode: "custom", skills: ["alpha"] }]);
    expect(onSave).toHaveBeenNthCalledWith(2, { mode: "custom", skills: ["alpha"] }, ["beta"]);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("skill-selection-save"));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(screen.queryByText("settings.host.skills.saveFailed")).toBeNull();
    expect(onSave.mock.calls[2]).toEqual([{ mode: "custom", skills: ["alpha"] }]);
  });
});
