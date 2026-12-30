/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SERVER_ID = "synthetic-pairing-host";

interface MockServerInfo {
  features: {
    daemonStatusRpc: boolean;
    relayConfig: boolean;
  };
  passwordConfigured: boolean;
}

interface MockSessionState {
  sessions: Record<string, { serverInfo: MockServerInfo }>;
}

interface PairingOffer {
  relayEnabled: boolean;
  url: string;
  clientName?: string;
}

interface MockPairingQuery {
  data: PairingOffer | undefined;
  error: Error | null;
  isPending: boolean;
  refetch: ReturnType<typeof vi.fn>;
}

interface MockQrQuery {
  data: string | undefined;
  isError: boolean;
}

interface MockTheme {
  colors: Record<string, string>;
  fontSize: Record<string, number>;
  fontWeight: Record<string, string>;
  spacing: Record<number, number>;
  borderRadius: Record<string, number>;
}

const mocks = vi.hoisted(() => {
  const client = {
    getDaemonPairingOffer: vi.fn(),
    getLastServerInfoMessage: vi.fn(() => ({
      features: { daemonStatusRpc: true, relayConfig: true },
    })),
  };
  const pairingQuery: MockPairingQuery = {
    data: undefined,
    error: null,
    isPending: false,
    refetch: vi.fn(async () => undefined),
  };
  const qrQuery: MockQrQuery = { data: undefined, isError: false };
  const patchConfig = vi.fn(async () => ({ relay: { enabled: true } }));
  const onClose = vi.fn();
  const t = (key: string) => {
    const translations: Record<string, string> = {
      "pairing.device.roleNameTitle": "Name this device",
      "pairing.device.roleNameDescription": "Choose the name shown to the host.",
      "pairing.device.roleNameLabel": "Device name",
      "pairing.device.roleNameHint": "Use a synthetic name.",
      "pairing.device.roleNamePlaceholder": "Device name",
      "pairing.device.generatePairingLink": "Generate pairing link",
      "pairing.device.unavailable": "Pairing is unavailable.",
      "pairing.device.retry": "Retry",
      "pairing.device.enableTitle": "Enable relay pairing",
      "pairing.device.enableDescription": "Enable relay to create a pairing link.",
      "pairing.device.relayDocs": "Relay security docs",
      "pairing.device.relayDocsAccessibility": "Open relay security docs",
      "pairing.device.enableRelay": "Enable relay",
      "pairing.device.enablingRelay": "Enabling relay",
      "pairing.device.notNow": "Not now",
      "pairing.device.updateRequired": "Update the host to enable relay.",
      "pairing.device.directConnectionHint": "Use a direct connection instead.",
      "pairing.device.roleNameRequired": "A device name is required.",
      "pairing.device.loadingOffer": "Loading pairing link…",
      "workspace.terminal.hostDisconnected": "Host is unavailable.",
    };
    return translations[key] ?? key;
  };
  const sessionState: MockSessionState = {
    sessions: {
      ["synthetic-pairing-host"]: {
        serverInfo: {
          features: { daemonStatusRpc: true, relayConfig: true },
          passwordConfigured: false,
        },
      },
    },
  };

  return {
    client,
    getPairingQuery: () => pairingQuery,
    getQrQuery: () => qrQuery,
    getUseMutationResult: () => ({ error: null, isPending: false, mutate: vi.fn() }),
    onClose,
    patchConfig,
    reset() {
      client.getDaemonPairingOffer.mockReset();
      pairingQuery.data = undefined;
      pairingQuery.error = null;
      pairingQuery.isPending = false;
      pairingQuery.refetch.mockReset();
      pairingQuery.refetch.mockResolvedValue(undefined);
      qrQuery.data = undefined;
      qrQuery.isError = false;
      patchConfig.mockReset();
      patchConfig.mockResolvedValue({ relay: { enabled: true } });
      onClose.mockReset();
    },
    sessionState,
    t,
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mocks.t }),
}));

vi.mock("react-native", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: MockTheme) => object) =>
      factory({
        colors: new Proxy({}, { get: () => "#000" }),
        fontSize: new Proxy({}, { get: () => 14 }),
        fontWeight: new Proxy({}, { get: () => "400" }),
        spacing: new Proxy({}, { get: () => 0 }),
        borderRadius: new Proxy({}, { get: () => 0 }),
      }),
  },
  withUnistyles: (component: React.ComponentType) => component,
}));

vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn(async () => undefined) }));
vi.mock("qrcode", () => ({ toString: vi.fn(async () => "<svg />") }));
vi.mock("react-native-svg", () => ({ SvgXml: () => null }));
vi.mock("lucide-react-native/icons/check", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/copy", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/rotate-cw", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/shield-check", () => ({ default: () => null }));

vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => null }));
vi.mock("@/components/ui/alert", () => ({
  Alert: ({
    children,
    description,
    testID,
  }: {
    children?: React.ReactNode;
    description?: string;
    testID?: string;
  }) => (
    <div data-testid={testID ?? "pair-device-alert"}>
      {description}
      {children}
    </div>
  ),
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
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));

vi.mock("@/components/ui/form-field", () => ({
  Field: ({
    children,
    hint,
    label,
    testID,
  }: {
    children?: React.ReactNode;
    hint?: string;
    label?: string;
    testID?: string;
  }) => (
    <label data-testid={testID}>
      <span>{label}</span>
      <span>{hint}</span>
      {children}
    </label>
  ),
  FormTextInput: React.forwardRef(function MockFormTextInput(
    {
      initialValue,
      onChangeText,
      onSubmitEditing,
      testID,
    }: {
      initialValue?: string;
      onChangeText?: (value: string) => void;
      onSubmitEditing?: () => void;
      testID?: string;
    },
    ref: React.ForwardedRef<{ replaceText(value: string): void }>,
  ) {
    const inputRef = React.useRef<HTMLInputElement | null>(null);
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
    React.useImperativeHandle(
      ref,
      () => ({
        replaceText(value: string) {
          if (inputRef.current) inputRef.current.value = value;
        },
      }),
      [],
    );
    return (
      <input
        ref={inputRef}
        data-testid={testID}
        defaultValue={initialValue}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
      />
    );
  }),
}));

vi.mock("@/components/relay-consent-prompt", () => ({
  RelayConsentPrompt: ({
    cancelLabel,
    description,
    onCancel,
    title,
  }: {
    cancelLabel: string;
    description: string;
    onCancel: () => void;
    title: string;
  }) => (
    <div data-testid="relay-consent-prompt">
      <h2>{title}</h2>
      <p>{description}</p>
      <button type="button" data-testid="pair-device-cancel" onClick={onCancel}>
        {cancelLabel}
      </button>
    </div>
  ),
}));

vi.mock("@/data/query", () => ({
  useFetchQuery: ({ queryKey }: { queryKey: readonly (string | null)[] }) =>
    queryKey[0] === "daemon-pairing-offer-qr" ? mocks.getQrQuery() : mocks.getPairingQuery(),
}));
vi.mock("@/data/daemon-pairing", () => ({
  daemonPairingOfferQueryKey: (serverId: string) => ["daemon-pairing-offer", serverId],
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ patchConfig: mocks.patchConfig }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => mocks.client,
  useHostRuntimeSnapshot: () => ({ connectionStatus: "online" }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: <T,>(selector: (state: MockSessionState) => T): T =>
    selector(mocks.sessionState),
}));
vi.mock("@tanstack/react-query", () => ({
  useMutation: () => mocks.getUseMutationResult(),
}));

import { PairDeviceSection } from "./pair-device-section";

function renderSection(visible = true) {
  return render(
    <PairDeviceSection serverId={SERVER_ID} visible={visible} onClose={mocks.onClose} />,
  );
}

function submitRoleName(name: string) {
  fireEvent.change(screen.getByTestId("pair-device-role-name-input"), {
    target: { value: name },
  });
  fireEvent.click(screen.getByTestId("pair-device-role-name-submit"));
}

beforeEach(() => {
  mocks.reset();
});

afterEach(() => {
  cleanup();
});

describe("PairDeviceSection upstream AO70", () => {
  it("renders the user-visible unavailable state without calling the pairing client", () => {
    mocks.getPairingQuery().data = { relayEnabled: true, url: "" };
    renderSection();
    submitRoleName("Synthetic Device");

    expect(screen.getByText("Pairing is unavailable.")).not.toBeNull();
    expect(mocks.client.getDaemonPairingOffer).not.toHaveBeenCalled();
  });

  it("shows pairing errors and exposes retry recovery without starting a network request", () => {
    mocks.getPairingQuery().error = new Error("Synthetic pairing failure");
    renderSection();
    submitRoleName("Synthetic Device");

    expect(screen.getByText("Synthetic pairing failure")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(mocks.getPairingQuery().refetch).toHaveBeenCalledTimes(1);
    expect(mocks.client.getDaemonPairingOffer).not.toHaveBeenCalled();
  });

  it("lets the user cancel relay consent and clears the role name when hidden then shown again", () => {
    renderSection();
    submitRoleName("Synthetic Device");

    expect(screen.getByTestId("relay-consent-prompt")).not.toBeNull();
    fireEvent.click(screen.getByTestId("pair-device-cancel"));
    expect(mocks.onClose).toHaveBeenCalledTimes(1);

    const rendered = renderSection(false);
    rendered.rerender(
      <PairDeviceSection serverId={SERVER_ID} visible={true} onClose={mocks.onClose} />,
    );
    expect((screen.getByTestId("pair-device-role-name-input") as HTMLInputElement).value).toBe("");
  });
});
