/** @vitest-environment jsdom */
import React from "react";
import { fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  profiles: [
    { id: "profile-1", name: "Build", provider: "codex", model: "gpt-5", notes: "Build tasks" },
  ],
  mutateProfiles: vi.fn(
    async (
      updater: (current: typeof mocks.profiles) => typeof mocks.profiles | null,
    ): Promise<typeof mocks.profiles | null> => {
      const next = updater(mocks.profiles);
      if (next === null) return null;
      mocks.profiles = next;
      return next;
    },
  ),
  confirmDialog: vi.fn(async () => true),
  toastError: vi.fn(),
}));

const applyProfileUpdater = async (
  updater: (current: typeof mocks.profiles) => typeof mocks.profiles | null,
): Promise<typeof mocks.profiles | null> => {
  const next = updater(mocks.profiles);
  if (next === null) return null;
  mocks.profiles = next;
  return next;
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => undefined },
}));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeIsConnected: () => true }));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [] }),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: mocks.toastError }) }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("@/agent-profiles/internal/use-agent-profiles", () => ({
  useAgentProfiles: () => ({
    profiles: mocks.profiles,
    isSupported: true,
    mutateProfiles: mocks.mutateProfiles,
  }),
  removeAgentProfileById: (profiles: typeof mocks.profiles, id: string) =>
    profiles.filter((p) => p.id !== id),
}));
vi.mock("@/components/page-layout", () => ({
  PageLayout: ({
    children,
    actions,
  }: {
    children?: React.ReactNode;
    actions?: React.ReactNode;
  }) => (
    <section>
      {actions}
      {children}
    </section>
  ),
}));
vi.mock("@/components/settings", () => ({
  SettingsAddRow: ({ onPress, testID }: { onPress?: () => void; testID?: string }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      Add
    </button>
  ),
}));
function MockFormTextInput({
  value,
  onChangeText,
}: {
  value?: string;
  onChangeText?: (value: string) => void;
}) {
  const handleChange = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.currentTarget.value),
    [onChangeText],
  );
  return <input value={value} onChange={handleChange} />;
}

vi.mock("@/components/ui/form-field", () => ({ FormTextInput: MockFormTextInput }));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
    accessibilityLabel,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
    accessibilityLabel?: string;
  }) => (
    <button type="button" data-testid={testID} aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/draggable-list", () => ({
  DraggableList: ({
    data,
    renderItem,
  }: {
    data: typeof mocks.profiles;
    renderItem: (x: {
      item: (typeof mocks.profiles)[number];
      index: number;
      isActive: boolean;
    }) => React.ReactNode;
  }) => (
    <div>
      {data.map((item, index) => (
        <React.Fragment key={item.id}>
          {renderItem({ item, index, isActive: false })}
        </React.Fragment>
      ))}
    </div>
  ),
}));
vi.mock("./agent-profile-row", () => ({
  AgentProfileRow: ({
    profile,
    onEdit,
    onRemove,
  }: {
    profile: { id: string; name: string };
    onEdit: (id: string) => void;
    onRemove: (id: string) => void;
  }) => {
    const edit = React.useCallback(() => onEdit(profile.id), [onEdit, profile.id]);
    const remove = React.useCallback(() => onRemove(profile.id), [onRemove, profile.id]);
    return (
      <div>
        <span>{profile.name}</span>
        <button type="button" aria-label={`Edit ${profile.name}`} onClick={edit}>
          Edit
        </button>
        <button type="button" aria-label={`Remove ${profile.name}`} onClick={remove}>
          Remove
        </button>
      </div>
    );
  },
}));
vi.mock("./agent-profile-edit-modal", () => ({
  AgentProfileEditModal: ({
    visible,
    onSave,
    onClose,
  }: {
    visible: boolean;
    onSave: (value: unknown) => Promise<void>;
    onClose: () => void;
  }) => {
    const save = React.useCallback(
      () =>
        void onSave({ name: "Saved", provider: "codex", model: "gpt-5" }).catch(() => undefined),
      [onSave],
    );
    return visible ? (
      <div data-testid="profile-edit-modal">
        <button type="button" onClick={save}>
          Save
        </button>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
    ) : null;
  },
}));
vi.mock("./agent-profile-drawer", () => ({
  AgentProfileDrawer: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/window-chrome-region", () => ({
  WindowChromeRegion: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/utils/desktop-window", () => ({
  WindowChromeRegion: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: (values: Record<string, unknown>) => values.web ?? values.default,
  },
  Pressable: ({ children, onPress }: { children?: React.ReactNode; onPress?: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => new Proxy({}, { get: () => ({}) }) },
  withUnistyles: (Component: React.ComponentType) => Component,
}));
vi.mock("lucide-react-native/icons/plus", () => ({ default: () => null }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/styles/settings", () => ({ settingsStyles: { card: {} } }));
vi.mock("@/styles/theme", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/styles/theme")>()),
  ICON_SIZE: { sm: 16 },
}));
vi.mock("@/components/ui/icon-color", () => ({ foregroundIconColorMapping: {} }));
vi.mock("./agent-profile-form-fields", () => ({ AgentProfileFormFields: () => null }));
vi.mock("../internal/use-profile-form-model", () => ({
  useAgentProfileFormSession: () => ({
    model: {
      getState: () => ({ isDirty: false, draftRevision: 0 }),
      subscribe: () => () => undefined,
    },
  }),
}));

import { AgentProfilesPage } from "./agent-profiles-section";

describe("AgentProfilesPage upstream AC70", () => {
  beforeEach(() => {
    mocks.profiles = [
      { id: "profile-1", name: "Build", provider: "codex", model: "gpt-5", notes: "Build tasks" },
    ];
    mocks.mutateProfiles.mockClear();
    mocks.confirmDialog.mockClear();
  });
  afterEach(cleanup);

  it("saves exact fields, removes the confirmed id, and updates the visible roster", async () => {
    const view = render(<AgentProfilesPage serverId="server-1" />);
    expect(screen.getByText("Build").textContent).toBe("Build");
    fireEvent.click(screen.getByRole("button", { name: "Edit Build" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.mutateProfiles).toHaveBeenCalled());
    const saveUpdater = mocks.mutateProfiles.mock.calls[0]?.[0] as
      | ((current: typeof mocks.profiles) => typeof mocks.profiles)
      | undefined;
    if (!saveUpdater) throw new Error("Expected save updater");
    expect(
      saveUpdater([
        { id: "profile-1", name: "Build", provider: "codex", model: "gpt-5", notes: "Build tasks" },
      ]),
    ).toEqual([{ id: "profile-1", name: "Saved", provider: "codex", model: "gpt-5" }]);
    expect(
      saveUpdater([
        { id: "profile-1", name: "Build", provider: "codex", model: "gpt-5", notes: "Build tasks" },
      ])[0],
    ).not.toHaveProperty("notes");

    fireEvent.click(screen.getByRole("button", { name: /Remove/ }));
    await waitFor(() => expect(mocks.confirmDialog).toHaveBeenCalled());
    await waitFor(() => expect(mocks.mutateProfiles).toHaveBeenCalledTimes(2));
    expect(mocks.profiles).toEqual([]);
    view.rerender(<AgentProfilesPage serverId="server-1" />);
    expect(screen.queryByText("Build")).toBeNull();
  });

  it("keeps cancel state, retries a null save, and recovers a failed removal", async () => {
    const view = render(<AgentProfilesPage serverId="server-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Build" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Build").textContent).toBe("Build");

    mocks.mutateProfiles.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole("button", { name: "Edit Build" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.mutateProfiles).toHaveBeenCalledTimes(1));

    mocks.mutateProfiles.mockImplementationOnce(applyProfileUpdater);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mocks.mutateProfiles).toHaveBeenCalledTimes(2));
    view.rerender(<AgentProfilesPage serverId="server-1" />);

    mocks.confirmDialog.mockResolvedValue(true);
    mocks.mutateProfiles.mockRejectedValueOnce(new Error("remove failed"));
    fireEvent.click(screen.getByRole("button", { name: /Remove/ }));
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith("common.errors.unableToSave: remove failed"),
    );
    expect(mocks.profiles).toHaveLength(1);

    mocks.mutateProfiles.mockImplementationOnce(applyProfileUpdater);
    fireEvent.click(screen.getByRole("button", { name: /Remove/ }));
    await waitFor(() => expect(mocks.profiles).toEqual([]));
    view.rerender(<AgentProfilesPage serverId="server-1" />);
    expect(screen.queryByText("Saved")).toBeNull();
  });
});
