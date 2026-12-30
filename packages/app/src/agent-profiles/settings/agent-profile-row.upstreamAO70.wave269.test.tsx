/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProfile } from "@getpaseo/protocol/messages";

interface MockTheme {
  borderRadius: Record<string, number>;
  borderWidth: Record<number, number>;
  colors: Record<string, string>;
  fontSize: Record<string, number>;
  fontWeight: Record<string, string>;
  spacing: Record<number, number>;
}

const callbacks = vi.hoisted(() => ({
  edit: vi.fn(),
  duplicate: vi.fn(),
  remove: vi.fn(),
  moveUp: vi.fn(),
  moveDown: vi.fn(),
  moveTop: vi.fn(),
}));

const PROFILE: AgentProfile = {
  id: "synthetic-profile",
  name: "Synthetic profile",
  provider: "synthetic-provider",
  model: "synthetic-model",
  options: { temperature: 1 },
  systemPrompt: "Use synthetic data.",
  notes: "Synthetic routing note",
  color: "blue",
  icon: "bot",
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string | number>) =>
      key
        .replace("{{name}}", String(values?.name ?? ""))
        .replace("{{count}}", String(values?.count ?? "")),
  }),
  initReactI18next: { type: "3rdParty", init: () => undefined },
}));
vi.mock("react-native", () => ({
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: MockTheme) => object) =>
      factory({
        borderRadius: new Proxy({}, { get: () => 0 }),
        borderWidth: new Proxy({}, { get: () => 1 }),
        colors: new Proxy({}, { get: () => "#000" }),
        fontSize: new Proxy({}, { get: () => 14 }),
        fontWeight: new Proxy({}, { get: () => "400" }),
        spacing: new Proxy({}, { get: () => 0 }),
      }),
  },
  withUnistyles: (component: React.ComponentType) => component,
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/hooks/pointer-capabilities", () => ({
  usePointerCapabilities: () => ({ finePointer: false, touchScreen: true }),
}));
vi.mock("@/components/sidebar/use-open-kebab-menu-visibility", () => ({
  useOpenKebabMenuVisibility: () => ({ showKebab: true, menuProps: {} }),
}));
vi.mock("@/components/draggable-list", () => ({ DraggableListHandle: () => null }));
vi.mock("@/components/ui/control-geometry", () => ({
  bySizing: (value: { touch: number; pointer: number }) => value.touch,
  ICON_BUTTON_SIZES: { small: { touch: 44, pointer: 32 } },
  mapLayout: () => ({}),
  TOUCH_TARGET: 44,
}));
vi.mock("@/components/ui/icon-color", () => ({
  extraMutedIconColorMapping: {},
  foregroundIconColorMapping: {},
  mutedIconColorMapping: {},
}));
vi.mock("@/components/ui/pane-content-toolbar", () => ({
  ToolbarButton: ({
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
vi.mock("@/components/ui/press-row", () => ({
  PressRow: ({
    actions,
    children,
    onPress,
    testID,
    pressTestID,
    trailing,
  }: {
    actions?: React.ReactNode;
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
    pressTestID?: string;
    trailing?: React.ReactNode;
  }) => (
    <div data-testid={testID}>
      <button type="button" data-testid={pressTestID} onClick={onPress}>
        {children}
      </button>
      {trailing}
      {actions}
    </div>
  ),
}));
vi.mock("../internal/agent-profile-glyph", () => ({ AgentProfileGlyph: () => null }));
vi.mock("@/styles/settings", () => ({ settingsStyles: { rowError: {} } }));
vi.mock("@/styles/theme", () => ({ ICON_SIZE: { sm: 14, xs: 12 } }));
vi.mock("lucide-react-native/icons/arrow-down", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/arrow-up", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/arrow-up-to-line", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/chevron-right", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/copy", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/grip-vertical", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/ellipsis-vertical", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/pencil", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/trash", () => ({ default: () => null }));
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
  DropdownMenuSeparator: () => <hr />,
}));

import { AgentProfileRow } from "./agent-profile-row";

beforeEach(() => {
  callbacks.edit.mockReset();
  callbacks.duplicate.mockReset();
  callbacks.remove.mockReset();
  callbacks.moveUp.mockReset();
  callbacks.moveDown.mockReset();
  callbacks.moveTop.mockReset();
});
afterEach(() => cleanup());

function renderRow(overrides: Partial<React.ComponentProps<typeof AgentProfileRow>> = {}) {
  return render(
    <AgentProfileRow
      serverId="synthetic-server"
      profile={PROFILE}
      entries={undefined}
      isFirst
      isLast
      {...overrides}
      onEdit={callbacks.edit}
      onDuplicate={callbacks.duplicate}
      onRemove={callbacks.remove}
      onMoveUp={callbacks.moveUp}
      onMoveDown={callbacks.moveDown}
      onMoveToTop={callbacks.moveTop}
    />,
  );
}

describe("AgentProfileRow upstream AO70 Wave269", () => {
  it("renders visible profile, fallback runtime summary, notes, and selection state", () => {
    renderRow({ selected: true });
    expect(screen.getByTestId("agent-profile-row-synthetic-profile").textContent).toContain(
      "Synthetic profile",
    );
    expect(screen.getByTestId("agent-profile-row-synthetic-profile").textContent).toContain(
      "synthetic-provider",
    );
    expect(screen.getByTestId("agent-profile-notes-synthetic-profile").textContent).toBe(
      "Synthetic routing note",
    );
  });

  it("fires edit, duplicate, move, and remove actions from the visible menu", () => {
    renderRow({ isFirst: false, isLast: false });
    fireEvent.click(screen.getByTestId("agent-profile-menu-synthetic-profile"));
    fireEvent.click(screen.getByTestId("agent-profile-edit-synthetic-profile"));
    fireEvent.click(screen.getByTestId("agent-profile-duplicate-synthetic-profile"));
    fireEvent.click(screen.getByTestId("agent-profile-move-up-synthetic-profile"));
    fireEvent.click(screen.getByTestId("agent-profile-move-down-synthetic-profile"));
    fireEvent.click(screen.getByTestId("agent-profile-move-top-synthetic-profile"));
    fireEvent.click(screen.getByTestId("agent-profile-remove-synthetic-profile"));
    expect(callbacks.edit).toHaveBeenCalledWith(PROFILE.id);
    expect(callbacks.duplicate).toHaveBeenCalledWith(PROFILE.id);
    expect(callbacks.moveUp).toHaveBeenCalledWith(PROFILE.id);
    expect(callbacks.moveDown).toHaveBeenCalledWith(PROFILE.id);
    expect(callbacks.moveTop).toHaveBeenCalledWith(PROFILE.id);
    expect(callbacks.remove).toHaveBeenCalledWith(PROFILE.id);
  });

  it("hides reorder affordance when reorderable is false and preserves compact notes", () => {
    renderRow({ compactLayout: true, reorderable: false });
    expect(screen.getByTestId("agent-profile-row-synthetic-profile").textContent).toContain(
      "Synthetic routing note",
    );
    expect(screen.queryByTestId("agent-profile-drag-synthetic-profile")).toBeNull();
  });
});
