/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  probe: vi.fn(async () => ({
    profile: { serverId: "server-new", connections: [] },
    serverId: "server-new",
    hostname: "new-host",
  })),
  beginLinkPairing: vi.fn(() => ({
    submit: vi.fn(async () => ({ status: "cancelled" as const })),
  })),
}));

const translate = vi.hoisted(() => {
  const values: Record<string, string> = {
    "pairing.direct.title": "Direct connection",
    "pairing.direct.helper": "Connect to a local Paseo daemon.",
    "pairing.direct.fields.host": "Host",
    "pairing.direct.fields.port": "Port",
    "pairing.direct.fields.useSsl": "Use SSL",
    "pairing.direct.fields.password": "Password",
    "pairing.direct.fields.optional": "Optional",
    "pairing.direct.fields.connectionUri": "Connection URI",
    "pairing.direct.advanced.show": "Show advanced",
    "pairing.direct.advanced.hide": "Hide advanced",
    "pairing.direct.actions.connect": "Connect",
    "pairing.direct.actions.connecting": "Connecting",
    "pairing.direct.actions.cancel": "Cancel",
    "pairing.direct.passwordVisibility.show": "Show password",
    "pairing.direct.passwordVisibility.hide": "Hide password",
    "pairing.direct.errors.hostRequired": "Host is required",
    "pairing.direct.errors.invalidPort": "Port must be between 1 and 65535",
    "pairing.direct.errors.invalidConnection": "Invalid connection",
    "pairing.direct.errors.failedTitle": "Connection failed",
    "pairing.direct.errors.failedToConnect": "Failed to connect",
    "pairing.direct.errors.noAdditionalDetails": "No additional details",
    "pairing.direct.errors.timedOut": "Connection timed out",
    "pairing.direct.errors.refused": "Connection refused",
    "pairing.direct.errors.hostNotFound": "Host not found",
    "pairing.direct.errors.hostUnreachable": "Host unreachable",
    "pairing.direct.errors.tlsError": "TLS error",
    "pairing.direct.errors.unableToConnect": "Unable to connect",
  };
  return (key: string) => values[key] ?? key;
});

const theme = vi.hoisted(() => ({
  colors: {
    accent: "#08f",
    accentForeground: "#fff",
    border: "#444",
    foreground: "#fff",
    foregroundMuted: "#aaa",
    surface2: "#222",
  },
  fontSize: { base: 15 },
  fontWeight: { medium: "500" },
  borderRadius: { lg: 8, sm: 4 },
  spacing: { 2: 8, 3: 12, 4: 16 },
}));

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  StyleSheet: { flatten: () => ({}) },
  Platform: {
    OS: "web",
    select: (values: Record<string, string>) => values.web ?? values.default,
  },
  Pressable: ({
    accessibilityLabel,
    accessibilityRole,
    accessibilityState,
    children,
    disabled,
    onPress,
    testID,
  }: {
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityState?: { checked?: boolean; disabled?: boolean };
    children?: React.ReactNode;
    disabled?: boolean;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button
      aria-checked={accessibilityState?.checked}
      aria-label={accessibilityLabel}
      data-testid={testID}
      disabled={disabled}
      onClick={onPress}
      role={accessibilityRole}
      type="button"
    >
      {children}
    </button>
  ),
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  TextInput: ({
    defaultValue,
    onChangeText,
    onKeyDown,
    placeholder,
    testID,
  }: {
    defaultValue?: string;
    onChangeText?: (value: string) => void;
    onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
    placeholder?: string;
    testID?: string;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.currentTarget.value),
      [onChangeText],
    );
    return (
      <input
        data-testid={testID}
        defaultValue={defaultValue}
        onChange={handleChange}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
      />
    );
  },
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));

vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => null }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "0.0.0" } } }));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => new Proxy({}, { get: () => ({}) }) },
  useUnistyles: () => ({ theme }),
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));

vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({ t: translate }),
}));
vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: ({ children }: { children?: React.ReactNode }) => children,
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("lucide-react-native", () => ({
  Check: () => <span data-testid="check-icon" />,
  ChevronDown: () => <span data-testid="chevron-down" />,
  ChevronRight: () => <span data-testid="chevron-right" />,
  Eye: () => <span data-testid="eye-icon" />,
  EyeOff: () => <span data-testid="eye-off-icon" />,
  Link2: () => <span data-testid="link-icon" />,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [],
  useHostMutations: () => ({
    beginLinkPairing: runtime.beginLinkPairing,
    probeAndUpsertDirectConnection: runtime.probe,
    probeAndUpdateHostConnection: vi.fn(),
  }),
}));

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: function MockAdaptiveModalSheet({
    children,
    footer,
    header,
    testID,
    visible,
  }: {
    children?: React.ReactNode;
    footer?: React.ReactNode;
    header?: { title?: string };
    testID?: string;
    visible: boolean;
  }) {
    if (!visible) return null;
    return (
      <section data-testid={testID}>
        <h1>{header?.title}</h1>
        {children}
        {footer}
      </section>
    );
  },
  AdaptiveTextInput: function MockAdaptiveTextInput({
    accessibilityLabel,
    initialValue,
    onChangeText,
    onSubmitEditing,
    placeholder,
    testID,
  }: {
    accessibilityLabel?: string;
    initialValue?: string;
    onChangeText?: (value: string) => void;
    onSubmitEditing?: () => void;
    placeholder?: string;
    testID?: string;
  }) {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.currentTarget.value),
      [onChangeText],
    );
    const handleKeyDown = React.useCallback(
      (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") onSubmitEditing?.();
      },
      [onSubmitEditing],
    );
    return (
      <input
        aria-label={accessibilityLabel}
        data-testid={testID}
        defaultValue={initialValue}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
      />
    );
  },
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: React.ReactNode }) => children,
  TooltipContent: () => null,
  TooltipTrigger: ({ children }: { children?: React.ReactNode }) => children,
}));
vi.mock("@/components/ui/button", () => ({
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
  }) => (
    <button data-testid={testID} disabled={disabled} onClick={onPress} type="button">
      {children}
    </button>
  ),
}));

import { AddHostModal } from "@/hosts/add-host/internal/add-host-modal";

afterEach(() => {
  cleanup();
  runtime.probe.mockReset();
  runtime.probe.mockResolvedValue({
    profile: { serverId: "server-new", connections: [] },
    serverId: "server-new",
    hostname: "new-host",
  });
});

describe("AddHostModal direct connection form", () => {
  it("renders the visible direct form and exposes its action controls", () => {
    render(<AddHostModal visible onClose={vi.fn()} onSaved={vi.fn()} />);

    expect(screen.getByTestId("direct-host-input")).not.toBeNull();
    expect(screen.getByTestId("direct-port-input")).not.toBeNull();
    expect(screen.getByText("Connect")).not.toBeNull();
    expect(screen.getByRole("checkbox", { name: "Use SSL" })).not.toBeNull();
  });

  it("switches between form and URI modes without losing the visible controls", () => {
    render(<AddHostModal visible onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "pairing.direct.modes.uri" }));
    expect(screen.getByTestId("direct-host-uri-input")).not.toBeNull();
    expect(screen.queryByTestId("direct-host-input")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "pairing.direct.modes.form" }));
    expect(screen.getByTestId("direct-host-input")).not.toBeNull();
    expect(screen.queryByTestId("direct-host-uri-input")).toBeNull();
  });

  it("toggles TLS and password visibility through the accessible controls", () => {
    render(<AddHostModal visible onClose={vi.fn()} />);

    const tls = screen.getByRole("checkbox", { name: "Use SSL" });
    expect(tls.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(tls);
    expect(tls.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("direct-ssl-toggle-checked")).not.toBeNull();

    const visibility = screen.getByRole("button", { name: "Show password" });
    fireEvent.click(visibility);
    expect(screen.getByRole("button", { name: "Hide password" })).not.toBeNull();
  });
});
