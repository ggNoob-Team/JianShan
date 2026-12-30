/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonHelloRejection } from "@getpaseo/client/internal/daemon-client";

interface RuntimeSnapshot {
  connectionEpoch: number;
  connectionStatus: "offline" | "online";
  helloRejection: DaemonHelloRejection | null;
  helloRejectionEpisode: number;
  lastError: string | null;
}

interface MockTheme {
  borderRadius: Record<string, number>;
  colors: Record<string, string>;
  fontSize: Record<string, number>;
  spacing: Record<number, number>;
}

const SERVER_ID = "synthetic-refusal-host";
const initialRejection: DaemonHelloRejection = {
  reason: "password_required",
  accepts: ["password"],
};

const mocks = vi.hoisted(() => {
  let snapshot: RuntimeSnapshot = {
    connectionEpoch: 1,
    connectionStatus: "offline",
    helloRejection: { reason: "password_required", accepts: ["password"] },
    helloRejectionEpisode: 1,
    lastError: null,
  };
  const listeners = new Set<() => void>();
  const submitHostPassword = vi.fn();
  const refusalAction = vi.fn();
  let canUpdateApp = false;
  const t = (key: string) => {
    const values: Record<string, string> = {
      "hostRefusal.passwordRequired.title": "Password required",
      "hostRefusal.passwordRequired.description": "Enter the host password.",
      "hostRefusal.incorrectPassword.title": "Incorrect password",
      "hostRefusal.passwordSheet.label": "Host password",
      "hostRefusal.passwordSheet.placeholder": "Password",
      "hostRefusal.passwordSheet.requiredError": "Password is required.",
      "hostRefusal.passwordSheet.connect": "Connect",
      "hostRefusal.passwordSheet.connecting": "Connecting",
      "hostRefusal.actions.pairLink": "Paste pairing link",
      "hostRefusal.actions.enterPassword": "Enter password",
      "hostRefusal.updateRequired.title": "Update required",
      "hostRefusal.updateRequired.unsupportedAuthDescription": "Unsupported sign-in method.",
      "hostRefusal.shortStatus.updateRequired": "Update required",
      "hostRefusal.actions.checkForUpdates": "Check for updates",
      "common.actions.dismiss": "Dismiss",
      "common.actions.retry": "Retry",
      "pairing.direct.errors.unableToConnect": "Unable to connect.",
    };
    return values[key] ?? key;
  };
  const runtimeStore = {
    getSnapshot: (serverId: string) => (serverId === SERVER_ID ? snapshot : null),
    runProbeCycleNow: vi.fn(async () => {
      if (snapshot.connectionEpoch === 1) {
        snapshot = {
          ...snapshot,
          connectionEpoch: 2,
          connectionStatus: "offline",
          helloRejection: null,
          lastError: "Synthetic retry failure",
        };
      } else {
        snapshot = {
          ...snapshot,
          connectionEpoch: 3,
          connectionStatus: "online",
          helloRejection: null,
          lastError: null,
        };
      }
      for (const listener of listeners) listener();
    }),
    subscribe: (serverId: string, listener: () => void) => {
      if (serverId !== SERVER_ID) return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    getRuntimeStore: () => runtimeStore,
    getSnapshot: () => snapshot,
    goOnline() {
      snapshot = {
        ...snapshot,
        connectionEpoch: 3,
        connectionStatus: "online",
        helloRejection: null,
        lastError: null,
      };
      for (const listener of listeners) listener();
    },

    listeners,
    refusalAction,
    setCanUpdateApp(value: boolean) {
      canUpdateApp = value;
    },
    getCanUpdateApp: () => canUpdateApp,
    reset(nextRejection: DaemonHelloRejection = initialRejection) {
      snapshot = {
        connectionEpoch: 1,
        connectionStatus: "offline",
        helloRejection: nextRejection,
        helloRejectionEpisode: 1,
        lastError: null,
      };
      listeners.clear();
      runtimeStore.runProbeCycleNow.mockClear();
      submitHostPassword.mockReset();
      refusalAction.mockReset();
    },
    submitHostPassword,
    t,
  };
});

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.t }) }));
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
        colors: new Proxy({}, { get: () => "#000" }),
        fontSize: new Proxy({}, { get: () => 14 }),
        spacing: new Proxy({}, { get: () => 0 }),
      }),
  },
  withUnistyles: (component: React.ComponentType) => component,
}));
vi.mock("lucide-react-native/icons/triangle-alert", () => ({ default: () => null }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/constants/platform", () => ({
  getIsElectron: () => mocks.getCanUpdateApp(),
  isWeb: true,
}));
vi.mock("@/components/headers/header-toggle-button", () => ({ HeaderToggleButton: () => null }));
vi.mock("@/components/ui/icon-button-chrome", () => ({ iconButtonChromeGlyphSize: () => 20 }));
vi.mock("@/components/ui/alert", () => ({
  Alert: ({
    description,
    title,
    testID,
  }: {
    description?: string;
    title?: string;
    testID?: string;
  }) => (
    <div data-testid={testID} role="alert">
      {title ?? description}
    </div>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({
    children,
    error,
    testID,
  }: {
    children?: React.ReactNode;
    error?: string | null;
    testID?: string;
  }) => (
    <div data-testid={testID}>
      {children}
      {error ? <div role="alert">{error}</div> : null}
    </div>
  ),
  FormTextInput: function MockFormTextInput({
    onChangeText,
    onSubmitEditing,
    testID,
  }: {
    onChangeText?: (value: string) => void;
    onSubmitEditing?: () => void;
    testID?: string;
  }) {
    const [value, setValue] = React.useState("");
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => {
        setValue(event.currentTarget.value);
        onChangeText?.(event.currentTarget.value);
      },
      [onChangeText],
    );
    const handleKeyDown = React.useCallback(
      (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") onSubmitEditing?.();
      },
      [onSubmitEditing],
    );
    return (
      <input data-testid={testID} value={value} onChange={handleChange} onKeyDown={handleKeyDown} />
    );
  },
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
vi.mock("@/components/adaptive-modal-sheet", () => ({
  SheetHeaderSubtitle: ({ text, testID }: { text: string; testID?: string }) => (
    <span data-testid={testID}>{text}</span>
  ),
  AdaptiveModalSheet: ({
    children,
    footer,
    header,
    testID,
  }: {
    children?: React.ReactNode;
    footer?: React.ReactNode;
    header?: { title: string };
    testID?: string;
  }) => (
    <section data-testid={testID} aria-label={header?.title}>
      {children}
      {footer}
    </section>
  ),
}));
vi.mock("@/hosts/host-refusal-alert", () => ({ useHostRefusalAction: () => mocks.refusalAction }));
vi.mock("@/runtime/host-runtime", async () => {
  const ReactModule = await import("react");
  return {
    getHostRuntimeStore: mocks.getRuntimeStore,
    useHostConfirmation: () => ({ pending: null }),
    useHostMutations: () => ({ submitHostPassword: mocks.submitHostPassword }),
    useHostRuntimeHelloRejection: (serverId: string) =>
      mocks.getRuntimeStore().getSnapshot(serverId)?.helloRejection ?? null,
    useHostRuntimeSnapshot: (serverId: string) =>
      ReactModule.useSyncExternalStore(
        (listener: () => void) => mocks.getRuntimeStore().subscribe(serverId, listener),
        () => mocks.getRuntimeStore().getSnapshot(serverId),
        () => mocks.getRuntimeStore().getSnapshot(serverId),
      ),
    useHosts: () => [{ serverId: SERVER_ID, label: "Synthetic host" }],
  };
});

import { registerActiveRefusalHost, resetHostRefusalSheetState } from "./host-refusal-sheet-state";
import { HostRefusalSheetHost } from "./host-refusal-sheet";

let unregister: (() => void) | null = null;

beforeEach(() => {
  resetHostRefusalSheetState();
  mocks.setCanUpdateApp(false);
  mocks.reset();
  unregister = registerActiveRefusalHost(SERVER_ID);
});

afterEach(() => {
  unregister?.();
  unregister = null;
  cleanup();
  resetHostRefusalSheetState();
});

describe("HostRefusalSheet upstream AO70 Wave228", () => {
  it("requires a password, surfaces incorrect credentials, and recovers when the host comes online", async () => {
    mocks.submitHostPassword
      .mockResolvedValueOnce({
        status: "rejected",
        rejection: { reason: "incorrect_password", accepts: ["password"] },
      })
      .mockResolvedValueOnce({ status: "online" });
    render(<HostRefusalSheetHost />);

    fireEvent.click(screen.getByTestId("host-refusal-sheet-submit"));
    expect(screen.getByRole("alert").textContent).toBe("Password is required.");

    fireEvent.change(screen.getByTestId("host-password-input"), {
      target: { value: "synthetic-secret" },
    });
    fireEvent.click(screen.getByTestId("host-refusal-sheet-submit"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Incorrect password"));

    fireEvent.change(screen.getByTestId("host-password-input"), {
      target: { value: "synthetic-retry" },
    });
    fireEvent.click(screen.getByTestId("host-refusal-sheet-submit"));
    await waitFor(() => expect(mocks.submitHostPassword).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Incorrect password")).toBeNull();
  });

  it("runs the update recovery action for an incompatible host", () => {
    mocks.setCanUpdateApp(true);
    mocks.reset({ reason: "incompatible_protocol", accepts: [] });
    render(<HostRefusalSheetHost />);

    expect(screen.getByTestId("host-refusal-sheet-primary-action").textContent).toBe(
      "Check for updates",
    );
    fireEvent.click(screen.getByTestId("host-refusal-sheet-primary-action"));

    expect(mocks.refusalAction).toHaveBeenCalledWith({ kind: "update_app" });
    expect(screen.queryByTestId("host-refusal-sheet")).toBeNull();
  });

  it("keeps a failed retry visible and recovers on the next probe", async () => {
    mocks.reset({ reason: "unsupported_auth", accepts: ["oauth"], message: "Synthetic refusal" });
    render(<HostRefusalSheetHost />);

    fireEvent.click(screen.getByTestId("host-refusal-sheet-primary-action"));
    await waitFor(() =>
      expect(screen.getByTestId("host-refusal-sheet-error").textContent).toBe(
        "Synthetic retry failure",
      ),
    );
    expect(screen.getByTestId("host-refusal-sheet-primary-action").textContent).toBe("Retry");

    fireEvent.click(screen.getByTestId("host-refusal-sheet-primary-action"));
    await waitFor(() => expect(screen.queryByTestId("host-refusal-sheet")).toBeNull());
    expect(mocks.getRuntimeStore().runProbeCycleNow).toHaveBeenCalledTimes(2);
  });
});
