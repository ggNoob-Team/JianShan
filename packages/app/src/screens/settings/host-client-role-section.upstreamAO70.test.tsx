/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultHostAppearance } from "@/hosts/appearance";
import type { HostProfile } from "@/types/host-connection";

interface MockTheme {
  borderRadius: Record<string, number>;
  colors: Record<string, string>;
  fontSize: Record<string, number>;
  spacing: Record<number, number>;
}

const mocks = vi.hoisted(() => ({
  error: vi.fn(),
  setIdentity: vi.fn(async () => undefined),
  t: (key: string, values?: Record<string, string>) =>
    key.replace("{{value}}", values?.value ?? ""),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: <T,>(options: { web?: T; default?: T }) => options.web ?? options.default,
  },
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: MockTheme) => object) =>
      factory({
        borderRadius: new Proxy({}, { get: () => 0 }),
        colors: new Proxy({}, { get: () => "#000" }),
        fontSize: new Proxy({}, { get: () => 14 }),
        spacing: new Proxy({}, { get: () => 0 }),
      }),
  },
  withUnistyles: (component: React.ComponentType) => component,
}));
vi.mock("lucide-react-native/icons/pencil", () => ({ default: () => null }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: mocks.error }) }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostMutations: () => ({ setHostClientIdentity: mocks.setIdentity }),
}));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  SettingsRow: ({
    children,
    hint,
    label,
  }: {
    children?: React.ReactNode;
    hint?: string;
    label?: string;
  }) => (
    <div>
      <span>{label}</span>
      <span>{hint}</span>
      {children}
    </div>
  ),
  SettingsSection: ({ children, title }: { children?: React.ReactNode; title: string }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));
vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({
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
  }: {
    children?: React.ReactNode;
    onSelect?: () => void;
  }) => (
    <button type="button" onClick={onSelect}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/dropdown-trigger", () => ({
  DropdownTrigger: ({
    children,
    disabled,
    testID,
  }: {
    children?: React.ReactNode;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/rename-modal", () => ({
  AdaptiveRenameModal: ({
    initialValue,
    onClose,
    onSubmit,
    submitLabel,
    testID,
    visible,
  }: {
    initialValue: string;
    onClose: () => void;
    onSubmit: (value: string) => Promise<void>;
    submitLabel: string;
    testID: string;
    visible: boolean;
  }) => {
    const [value, setValue] = React.useState(initialValue);
    const [error, setError] = React.useState<string | null>(null);
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => setValue(event.currentTarget.value),
      [],
    );
    const handleSubmit = React.useCallback(async () => {
      try {
        await onSubmit(value);
        onClose();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    }, [onClose, onSubmit, value]);
    if (!visible) return null;
    return (
      <div role="dialog" data-testid={testID}>
        {error ? <div role="alert">{error}</div> : null}
        <input data-testid={`${testID}-input`} value={value} onChange={handleChange} />
        <button type="button" onClick={handleSubmit}>
          {submitLabel}
        </button>
        <button type="button" onClick={onClose}>
          common.actions.cancel
        </button>
      </div>
    );
  },
}));

import { HostClientRoleSection } from "./host-client-role-section";

const HOST: HostProfile = {
  serverId: "synthetic-local",
  clientName: "Synthetic client",
  label: "Synthetic host",
  role: "admin",
  appearance: defaultHostAppearance(),
  lifecycle: {},
  connections: [],
  preferredConnectionId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const HOST_WITHOUT_NAME: HostProfile = { ...HOST, clientName: undefined };

beforeEach(() => {
  mocks.error.mockReset();
  mocks.setIdentity.mockReset();
  mocks.setIdentity.mockResolvedValue(undefined);
});

afterEach(() => cleanup());

describe("HostClientRoleSection upstream AO70", () => {
  it("renders the current name and role, then saves a renamed client", async () => {
    render(<HostClientRoleSection host={HOST} />);

    expect(screen.getByTestId("host-client-role-section").textContent).toContain(
      "Synthetic client",
    );
    expect(screen.getByTestId("host-client-role-type-trigger").textContent).toBe(
      "settings.host.localRole.type.options.admin",
    );

    fireEvent.click(screen.getByTestId("host-client-role-name-edit"));
    fireEvent.change(screen.getByTestId("host-client-role-name-modal-input"), {
      target: { value: "Renamed synthetic client" },
    });
    fireEvent.click(screen.getByRole("button", { name: "settings.host.localRole.name.submit" }));

    await waitFor(() =>
      expect(mocks.setIdentity).toHaveBeenCalledWith(HOST.serverId, {
        clientName: "Renamed synthetic client",
        role: "admin",
      }),
    );
  });

  it("shows a visible save error when changing role fails and disables role selection without a name", async () => {
    mocks.setIdentity.mockRejectedValueOnce(new Error("Synthetic role save failure"));
    render(<HostClientRoleSection host={HOST} />);

    fireEvent.click(screen.getByText("settings.host.localRole.type.options.member"));
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith("errors.unableToSave"));

    cleanup();
    render(<HostClientRoleSection host={HOST_WITHOUT_NAME} />);
    expect(screen.getByTestId("host-client-role-type-trigger").hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("settings.host.localRole.name.unset")).not.toBeNull();
  });
});
