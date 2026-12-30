/** @vitest-environment jsdom */
import React from "react";
import { fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  save: vi.fn(async () => undefined),
  close: vi.fn(),
  duplicate: vi.fn(),
  remove: vi.fn(),
  setAppearance: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => undefined },
}));
vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: (values: Record<string, unknown>) => values.web ?? values.default,
  },
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => new Proxy({}, { get: () => ({}) }) },
  withUnistyles: (Component: React.ComponentType) => Component,
}));
vi.mock("lucide-react-native/icons/arrow-down", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/arrow-up", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/copy", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/ellipsis-vertical", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/trash", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/x", () => ({ default: () => null }));
vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/keyboard", () => ({
  useOverlayRegistration: () => ({ ref: () => {} }),
  useOverlayLayer: () => 1,
}));
vi.mock("@/lib/overlay-root", () => ({
  OverlayLayerProvider: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  useOverlayLayer: () => 1,
}));
vi.mock("@/components/desktop/titlebar-drag-surface", () => ({
  TitlebarDragSurface: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/utils/desktop-window", () => ({
  WindowChromeRegion: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  WindowChromeSafeArea: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/dismiss-backdrop", () => ({
  DismissBackdrop: ({ onPress }: { onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      Backdrop
    </button>
  ),
}));
vi.mock("@/components/ui/scroll-view", () => ({
  ScrollView: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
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
vi.mock("./agent-profile-appearance-field", () => ({
  AgentProfileIconButton: () => <button type="button">Appearance</button>,
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [] }),
}));
vi.mock("../internal/use-profile-form-model", () => ({
  useAgentProfileFormSession: () => ({
    model: { setAppearance: mocks.setAppearance },
    state: {
      name: "Build",
      icon: "bot",
      color: "blue",
      provider: "codex",
      providerDisplay: { label: "Codex" },
      modelDisplay: { label: "gpt-5" },
      isSubmitting: false,
      canSubmit: true,
      submitError: null,
    },
    isDirty: false,
    save: mocks.save,
  }),
}));
vi.mock("./agent-profile-form-fields", () => ({
  AgentProfileFormFields: ({ state }: { state: { submitError: string | null } }) => (
    <div data-testid="profile-form-fields">
      Fields{state.submitError ? `:${state.submitError}` : ""}
    </div>
  ),
}));

import { AgentProfileDrawer } from "./agent-profile-drawer";
import { openAgentProfileForm } from "../internal/profile-form-model";
import type { AgentProfileFormSession } from "../internal/use-profile-form-model";

const profile = { id: "profile-1", name: "Build", provider: "codex", model: "gpt-5" };

function session(save: () => Promise<boolean> = async () => true): AgentProfileFormSession {
  const model = openAgentProfileForm({ mode: "edit", profile, entries: [] });
  return { model, state: model.getState(), isDirty: false, save };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AgentProfileDrawer upstream AQ70 Wave276", () => {
  test("mounts edit drawer with fields, navigation, duplicate/remove, appearance, and close controls", () => {
    render(
      <AgentProfileDrawer
        serverId="server-1"
        mode="edit"
        profile={profile}
        session={session()}
        onClose={mocks.close}
        onSave={mocks.save}
        onDuplicate={mocks.duplicate}
        onRemove={mocks.remove}
        canStepPrev
        canStepNext
        onStepPrev={mocks.close}
        onStepNext={mocks.close}
      />,
    );
    expect(screen.getByTestId("agent-profile-drawer").getAttribute("data-testid")).toBe(
      "agent-profile-drawer",
    );
    expect(screen.getByTestId("agent-profile-drawer-title").textContent).toContain("Build");
    expect(screen.getByTestId("profile-form-fields").textContent).toContain("Fields");
    fireEvent.click(screen.getByTestId("agent-profile-drawer-prev"));
    fireEvent.click(screen.getByTestId("agent-profile-drawer-next"));
    fireEvent.click(screen.getByTestId("agent-profile-drawer-close"));
    expect(mocks.close).toHaveBeenCalledTimes(3);
  });

  test("keeps failed save visible and retries successfully", async () => {
    let attempts = 0;
    const save = vi.fn<() => Promise<boolean>>(async () => {
      attempts += 1;
      return attempts > 1;
    });
    const saveSession = session(save);
    const { rerender } = render(
      <AgentProfileDrawer
        serverId="server-1"
        mode="create"
        session={saveSession}
        onClose={mocks.close}
        onSave={mocks.save}
      />,
    );
    fireEvent.click(screen.getByTestId("agent-profile-save-button"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    saveSession.state = { ...saveSession.state, submitError: "synthetic save failure" };
    rerender(
      <AgentProfileDrawer
        serverId="server-1"
        mode="create"
        session={saveSession}
        onClose={mocks.close}
        onSave={mocks.save}
      />,
    );
    expect(screen.getByTestId("profile-form-fields").textContent).toContain(
      "synthetic save failure",
    );
    fireEvent.click(screen.getByTestId("agent-profile-save-button"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    saveSession.state = { ...saveSession.state, submitError: null };
    rerender(
      <AgentProfileDrawer
        serverId="server-1"
        mode="create"
        session={saveSession}
        onClose={mocks.close}
        onSave={mocks.save}
      />,
    );
    expect(screen.getByTestId("profile-form-fields").textContent).toBe("Fields");
  });

  test("runs remove and duplicate callbacks only for the current profile", () => {
    render(
      <AgentProfileDrawer
        serverId="server-1"
        mode="edit"
        profile={profile}
        session={session()}
        onClose={mocks.close}
        onSave={mocks.save}
        onDuplicate={mocks.duplicate}
        onRemove={mocks.remove}
      />,
    );
    fireEvent.click(screen.getByTestId("agent-profile-drawer-more"));
    fireEvent.click(screen.getByTestId("agent-profile-drawer-duplicate"));
    fireEvent.click(screen.getByTestId("agent-profile-drawer-more"));
    fireEvent.click(screen.getByTestId("agent-profile-drawer-remove"));
    expect(mocks.duplicate).toHaveBeenCalledWith("profile-1");
    expect(mocks.remove).toHaveBeenCalledWith("profile-1");
  });
});
