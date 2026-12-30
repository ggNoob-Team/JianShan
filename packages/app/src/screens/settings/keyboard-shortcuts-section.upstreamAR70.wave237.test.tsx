// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  overrides: {} as Record<string, string | null>,
  setOverride: vi.fn(async () => undefined),
  clearOverride: vi.fn(async () => undefined),
  removeOverride: vi.fn(async () => undefined),
  resetAll: vi.fn(async () => undefined),
  captureHandler: null as ((event: Record<string, unknown>) => boolean) | null,
  checkCapture: vi.fn(() => ({ canFire: true, conflicts: [] })),
  collisionNotices: new Map<string, { kind: "collision"; actionLabels: string[] }>(),
  setCapturingShortcut: vi.fn(),
  menuCapture: vi.fn(),
}));

const binding = {
  id: "workspace-tab-next",
  actionId: "paseo/workspace.tab.next",
  combo: "Control+Tab",
  defaultCombo: "Control+Tab",
  parsedChord: [],
  owner: null,
  preventDefault: true,
  stopPropagation: false,
  holdRelease: false,
  isOverridden: false,
  registeredAt: 1,
};

vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: <T,>(options: { web?: T; default?: T }) => options.web ?? options.default,
  },
  View: ({ children, testID, ...props }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID} {...props}>
      {children}
    </div>
  ),
  Text: ({ children, testID, ...props }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID} {...props}>
      {children}
    </span>
  ),
}));

vi.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/desktop/host", () => ({
  getDesktopHost: () => ({ menu: { setCapturingShortcut: mocks.menuCapture } }),
}));
vi.mock("@/utils/shortcut-platform", () => ({ getShortcutOs: () => "windows" }));
vi.mock("@/plugins/registry", () => ({ useInstalledPlugins: () => [] }));
vi.mock("@/plugins/shortcuts", () => ({ usePluginShortcutSections: () => [] }));
vi.mock("@/actions", () => ({ useActionRegistry: () => ({}) }));
vi.mock("@/stores/keyboard-shortcuts-store", () => ({
  useKeyboardShortcutsStore: (
    selector: (state: {
      capturingShortcut: boolean;
      setCapturingShortcut: (value: boolean) => void;
    }) => unknown,
  ) => selector({ capturingShortcut: false, setCapturingShortcut: mocks.setCapturingShortcut }),
}));
vi.mock("@/hooks/use-keyboard-shortcut-overrides", () => ({
  useKeyboardShortcutOverrides: () => ({
    overrides: mocks.overrides,
    hasOverrides: Object.keys(mocks.overrides).length > 0,
    isLoading: false,
    setOverride: mocks.setOverride,
    clearOverride: mocks.clearOverride,
    removeOverride: mocks.removeOverride,
    resetAll: mocks.resetAll,
  }),
}));
vi.mock("@/keyboard", () => ({
  getDisplayPlatform: () => ({ isMac: false, usesDesktopBindings: true }),
  getShortcutOs: () => "windows",
  isCaptureComplete: (_binding: unknown, combos: string[]) => combos.length > 0,
  normalizeCapturedCombo: (_binding: unknown, combo: string) => combo,
  useHardwareKeyboardPresent: () => true,
  useKeybindingRegistry: () => ({
    checkCapture: mocks.checkCapture,
    getConflicts: () => [],
    subscribe: () => () => undefined,
    getBindings: () => [binding],
  }),
  useKeybindings: () => [binding],
  useOverlayRegistration: (input: { onKeyDown: (event: Record<string, unknown>) => boolean }) => {
    mocks.captureHandler = input.onKeyDown;
  },
}));
vi.mock("@/keyboard/shortcut-string", () => ({
  comboStringToShortcutKeys: (combo: string) => [[combo]],
  heldModifiersFromEvent: () => null,
  keyboardEventToComboString: () => "Control+KeyK",
}));
vi.mock("@/core-actions", () => ({
  buildShortcutSections: () => [
    {
      id: "workspace",
      title: "settings.shortcuts.sections.workspace",
      rows: [
        {
          id: "workspace-tab-next",
          label: "settings.shortcuts.actions.workspaceTabNext",
          chord: [["Control+Tab"]],
          binding,
        },
      ],
    },
  ],
}));
vi.mock("./shortcut-notices", () => ({
  actionLabeler: () => () => "Workspace tab next",
  captureNoticeFor: (captureCheck: { canFire: boolean }) =>
    captureCheck.canFire ? null : { kind: "collision", actionLabels: ["Workspace tab previous"] },
  collisionNoticesFor: () => mocks.collisionNotices,
}));
vi.mock("./shortcut-row-name", () => ({
  menuNamesByRow: () => new Map([["workspace-tab-next", "Workspace tab next"]]),
}));
vi.mock("@/components/settings", () => ({
  SettingsSection: ({
    children,
    title,
    trailing,
  }: {
    children?: React.ReactNode;
    title: string;
    trailing?: React.ReactNode;
  }) => (
    <section aria-label={title}>
      {trailing}
      {children}
    </section>
  ),
  SettingsCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsRow: ({
    children,
    label,
    hint,
    testID,
  }: {
    children?: React.ReactNode;
    label: string;
    hint?: React.ReactNode;
    testID?: string;
  }) => (
    <div data-testid={testID}>
      <span>{label}</span>
      {hint}
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onSelect,
    testID,
  }: {
    children?: React.ReactNode;
    onSelect?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onSelect}>
      {children}
    </button>
  ),
  DropdownMenuTrigger: ({
    children,
    accessibilityLabel,
    testID,
  }: {
    children?: React.ReactNode | ((state: { hovered: boolean; open: boolean }) => React.ReactNode);
    accessibilityLabel?: string;
    testID?: string;
  }) => {
    const content =
      typeof children === "function" ? children({ hovered: false, open: true }) : children;
    return (
      <button type="button" aria-label={accessibilityLabel} data-testid={testID}>
        {content}
      </button>
    );
  },
}));
vi.mock("@/components/ui/shortcut", () => ({
  Shortcut: ({ chord }: { chord: string[][] }) => <span>{chord.flat().join(" ")}</span>,
}));
vi.mock("lucide-react-native/icons/ellipsis", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/pencil", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/undo-2", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/x", () => ({ default: () => null }));

import { KeyboardShortcutsSection } from "./keyboard-shortcuts-section";

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  mocks.overrides = {};
  mocks.setOverride.mockClear();
  mocks.clearOverride.mockClear();
  mocks.removeOverride.mockClear();
  mocks.resetAll.mockClear();
  mocks.checkCapture.mockReset();
  mocks.checkCapture.mockReturnValue({ canFire: true, conflicts: [] });
  mocks.collisionNotices.clear();
  mocks.captureHandler = null;
  mocks.setCapturingShortcut.mockClear();
  mocks.menuCapture.mockClear();
});

describe("KeyboardShortcutsSection upstream settings behavior", () => {
  it("renders the configured shortcut and its rebind action", () => {
    render(<KeyboardShortcutsSection />);

    expect(screen.getByTestId("shortcut-row-workspace-tab-next").textContent).toContain(
      "settings.shortcuts.actions.workspaceTabNext",
    );
    expect(screen.getByTestId("shortcut-row-workspace-tab-next").textContent).toContain(
      "Control+Tab",
    );
    expect(screen.getByTestId("shortcut-bind-workspace-tab-next").textContent).toBe(
      "settings.shortcuts.actions.rebind",
    );
  });

  it("captures a new combo, saves it to the memory override store, and releases capture", async () => {
    render(<KeyboardShortcutsSection />);
    fireEvent.click(screen.getByTestId("shortcut-bind-workspace-tab-next"));
    expect(mocks.setCapturingShortcut).toHaveBeenCalledWith(true);
    expect(mocks.captureHandler).not.toBeNull();

    const handled = mocks.captureHandler?.({
      code: "KeyK",
      key: "k",
      ctrlKey: true,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
    });
    expect(handled).toBe(true);
    await waitFor(() =>
      expect(screen.getByText("settings.shortcuts.actions.done").textContent).toBe(
        "settings.shortcuts.actions.done",
      ),
    );

    fireEvent.click(screen.getByText("settings.shortcuts.actions.done"));
    await Promise.resolve();
    expect(mocks.setOverride).toHaveBeenCalledExactlyOnceWith("workspace-tab-next", "Control+KeyK");
    expect(mocks.setCapturingShortcut).toHaveBeenCalledWith(false);
  });

  it("shows a collision notice when the configured shortcut conflicts", () => {
    mocks.collisionNotices.set("workspace-tab-next", {
      kind: "collision",
      actionLabels: ["Workspace tab previous"],
    });
    render(<KeyboardShortcutsSection />);

    expect(screen.getByTestId("shortcut-row-workspace-tab-next").textContent).toContain(
      "settings.shortcuts.collidesWith",
    );
  });

  it("clears an override and resets it to the default binding", () => {
    mocks.overrides = { "workspace-tab-next": "Control+KeyK" };
    render(<KeyboardShortcutsSection />);

    fireEvent.click(screen.getByTestId("shortcut-clear-workspace-tab-next"));
    expect(mocks.clearOverride).toHaveBeenCalledExactlyOnceWith("workspace-tab-next");

    fireEvent.click(screen.getByTestId("shortcut-reset-workspace-tab-next"));
    expect(mocks.removeOverride).toHaveBeenCalledExactlyOnceWith("workspace-tab-next");
  });
});
