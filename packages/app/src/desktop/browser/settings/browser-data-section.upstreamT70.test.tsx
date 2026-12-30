/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { host, catalog, confirmDialog, toastShow, toastError, browserState } = vi.hoisted(() => {
  const state = { browsersById: {} as Record<string, { browserId: string; profileSlug: string }> };
  return {
    host: {
      browser: {
        listProfiles: vi.fn(async () => []),
        createProfile: vi.fn(async () => ({ ok: true })),
        renameProfile: vi.fn(async () => ({ ok: true })),
        clearProfile: vi.fn(async () => undefined),
        removeProfile: vi.fn(async () => ({ ok: true })),
      },
    },
    catalog: {
      data: [{ slug: "personal", name: "Personal", color: "violet" as const }],
      refetch: vi.fn(async () => undefined),
    },
    confirmDialog: vi.fn(async () => true),
    toastShow: vi.fn(),
    toastError: vi.fn(),
    browserState: state,
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${Object.values(values).join(",")}` : key,
  }),
}));
vi.mock("@/desktop/host", () => ({ getDesktopHost: () => host }));
vi.mock("../profiles", () => ({
  DEFAULT_BROWSER_PROFILE_SLUG: "default",
  pickNextBrowserProfileColor: () => "blue",
  useBrowserProfileCatalog: () => catalog,
}));
vi.mock("@/desktop/browser/store", () => ({
  useBrowserStore: Object.assign(
    (selector: (state: typeof browserState) => unknown) => selector(browserState),
    { getState: () => browserState },
  ),
}));
vi.mock("@/stores/workspace-layout-store", () => ({
  collectAllTabs: () => [],
  useWorkspaceLayoutStore: Object.assign(
    (selector: (state: { layoutByWorkspace: Record<string, null> }) => unknown) =>
      selector({ layoutByWorkspace: {} }),
    { getState: () => ({ layoutByWorkspace: {}, closeTab: vi.fn() }) },
  ),
}));
vi.mock("@/runtime/host-runtime", () => ({ getHostRuntimeStore: () => ({ getHosts: () => [] }) }));
vi.mock("@/desktop/browser/resident-webviews", () => ({ removeResidentBrowserWebview: vi.fn() }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog }));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ show: toastShow, error: toastError }),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: Record<string, unknown>) => unknown) =>
      factory({
        colors: {
          foreground: "#111",
          foregroundMuted: "#777",
          destructive: "#b00",
          surface1: "#fff",
          border: "#ddd",
          interactionHighlight: "#eee",
        },
        spacing: { 1: 4, 1.5: 6, 2: 8, 3: 12, 4: 16 },
        fontSize: { sm: 12, base: 14 },
        fontWeight: { normal: "400" },
        borderRadius: { md: 8, lg: 12 },
      }),
  },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: (options: { web?: string; default?: string }) => options.web ?? options.default,
  },
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    children,
    footer,
    testID,
  }: {
    visible: boolean;
    children?: React.ReactNode;
    footer?: React.ReactNode;
    testID?: string;
  }) =>
    visible ? (
      <div data-testid={testID}>
        {children}
        {footer}
      </div>
    ) : null,
}));
vi.mock("@/components/settings", () => ({
  SettingsSection: ({ children }: { children?: React.ReactNode }) => <section>{children}</section>,
  SettingsCard: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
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
      {hint ? <span>{hint}</span> : null}
      {children}
    </div>
  ),
  SettingsAddRow: ({
    label,
    onPress,
    testID,
  }: {
    label: string;
    onPress: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {label}
    </button>
  ),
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
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({
    children,
    onPress,
    testID,
    accessibilityLabel,
    disabled,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
    accessibilityLabel?: string;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      data-testid={testID}
      aria-label={accessibilityLabel}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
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
vi.mock("@/components/ui/form-field", () => ({
  Field: ({
    children,
    label,
    error,
    testID,
  }: {
    children?: React.ReactNode;
    label: string;
    error?: string | null;
    testID?: string;
  }) => (
    <label data-testid={testID}>
      {label}
      {children}
      {error ? <span>{error}</span> : null}
    </label>
  ),
  FormTextInput: ({
    initialValue,
    onChangeText,
    testID,
  }: {
    initialValue: string;
    onChangeText: (value: string) => void;
    testID?: string;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText(event.currentTarget.value),
      [onChangeText],
    );
    return <input data-testid={testID} defaultValue={initialValue} onChange={handleChange} />;
  },
}));
vi.mock("@/components/ui/identity-icon-badge", () => ({
  IdentityIconBadge: () => <span data-testid="identity-icon" />,
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading-spinner" />,
}));
vi.mock("@/workspace-labels/swatch", () => ({
  WorkspaceLabelSwatchRow: () => <div data-testid="color-swatches" />,
}));
vi.mock("lucide-react-native/icons/ellipsis-vertical", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/pencil", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/rotate-ccw", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/trash", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/user-round", () => ({ default: () => null }));

import { BrowserDataSection } from "./browser-data-section";

afterEach(() => {
  cleanup();
  host.browser.clearProfile.mockReset();
  host.browser.clearProfile.mockResolvedValue(undefined);
  host.browser.renameProfile.mockReset();
  host.browser.renameProfile.mockResolvedValue({ ok: true });
  confirmDialog.mockReset();
  confirmDialog.mockResolvedValue(true);
  toastShow.mockClear();
  toastError.mockClear();
});

describe("browser data settings upstream contract", () => {
  it("opens a profile editor, validates the visible form, and saves a renamed profile", async () => {
    render(<BrowserDataSection />);
    fireEvent.click(screen.getByTestId("settings-browser-profile-menu-personal"));
    fireEvent.click(screen.getByTestId("settings-browser-profile-rename-personal"));
    const input = screen.getByTestId("settings-browser-profile-name-input");
    fireEvent.change(input, { target: { value: "Personal renamed" } });
    fireEvent.click(screen.getByTestId("settings-browser-profile-modal-submit"));
    await act(async () => await Promise.resolve());
    expect(host.browser.renameProfile).toHaveBeenCalledWith({
      slug: "personal",
      name: "Personal renamed",
      color: "violet",
    });
    expect(catalog.refetch).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("settings-browser-profile-modal")).toBeNull();
  });

  it("supports canceling a clear confirmation and retries after bridge failure", async () => {
    render(<BrowserDataSection />);
    confirmDialog.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByTestId("settings-browser-profile-clear-default"));
    await act(async () => await Promise.resolve());
    expect(host.browser.clearProfile).not.toHaveBeenCalled();

    confirmDialog.mockResolvedValueOnce(true);
    host.browser.clearProfile.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByTestId("settings-browser-profile-clear-default"));
    await act(async () => await Promise.resolve());
    expect(toastError).toHaveBeenCalledOnce();

    host.browser.clearProfile.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByTestId("settings-browser-profile-clear-default"));
    await act(async () => await Promise.resolve());
    expect(host.browser.clearProfile).toHaveBeenCalledTimes(2);
    expect(toastShow).toHaveBeenCalledWith(expect.any(String), { variant: "success" });
  });
});
