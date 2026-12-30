/** @vitest-environment jsdom */

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SERVER_ID = "synthetic-daemon-password-host";

interface SaveResult {
  disconnectedSessionCount: number;
}

interface MockSessionState {
  sessions: Record<string, never>;
}

interface MockTheme {
  spacing: Record<number, number>;
  borderWidth: Record<number, number>;
  colors: Record<string, string>;
}

const mocks = vi.hoisted(() => {
  const client = {
    setDaemonPassword:
      vi.fn<
        (payload: { password: string | null; currentPassword?: string }) => Promise<SaveResult>
      >(),
  };
  const setHostPassword = vi.fn<(serverId: string, password: string) => Promise<void>>();
  const toastShow = vi.fn();
  const onClose = vi.fn();
  const t = (key: string, options?: Record<string, string | number>) => {
    const translations: Record<string, string> = {
      "devices.password.setTitle": "Set daemon password",
      "devices.password.setInfo": "Set a password for this daemon.",
      "devices.password.fields.new": "New password",
      "devices.password.fields.confirm": "Confirm password",
      "devices.password.setAction": "Set password",
      "devices.password.setting": "Setting password",
      "devices.password.show": "Show password",
      "devices.password.hide": "Hide password",
      "devices.password.errors.tooShort": "Password is too short.",
      "devices.password.errors.mismatch": "Passwords do not match.",
      "errors.unableToSave": "Unable to save password.",
      "common.actions.cancel": "Cancel",
    };
    if (key === "devices.password.toast.set") return "Password set";
    if (key === "devices.password.toast.setDisconnectedOne")
      return "Password set; one session disconnected";
    if (key === "devices.password.toast.setDisconnectedOther") {
      return `Password set; ${String(options?.count)} sessions disconnected`;
    }
    return translations[key] ?? key;
  };

  return {
    client,
    getHostMutations: () => ({ setHostPassword }),
    onClose,
    reset() {
      client.setDaemonPassword.mockReset();
      client.setDaemonPassword.mockResolvedValue({ disconnectedSessionCount: 0 });
      setHostPassword.mockReset();
      setHostPassword.mockResolvedValue(undefined);
      toastShow.mockReset();
      onClose.mockReset();
    },
    sessionState: { sessions: {} } as MockSessionState,
    t,
    toast: { show: toastShow },
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mocks.t }),
}));

vi.mock("@getpaseo/client", () => ({
  DaemonRpcError: class DaemonRpcError extends Error {
    code = "";
    userMessage = "";
  },
}));

vi.mock("react-native", () => ({
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: MockTheme) => object) =>
      factory({
        spacing: new Proxy({}, { get: () => 0 }),
        borderWidth: new Proxy({}, { get: () => 1 }),
        colors: new Proxy({}, { get: () => "#000" }),
      }),
  },
}));

vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => mocks.toast }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn() }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: <T,>(selector: (state: MockSessionState) => T) => selector(mocks.sessionState),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostMutations: () => mocks.getHostMutations(),
  useHostRuntimeClient: () => mocks.client,
  useHosts: () => [],
}));

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    header,
    onClose,
    testID,
    visible,
  }: {
    children?: React.ReactNode;
    header?: { title: string };
    onClose: () => void;
    testID?: string;
    visible: boolean;
  }) =>
    visible ? (
      <section data-testid={testID} aria-label={header?.title}>
        <button type="button" data-testid="sheet-close" onClick={onClose}>
          Close sheet
        </button>
        {children}
      </section>
    ) : null,
}));

vi.mock("@/components/ui/alert", () => ({
  Alert: ({ description, testID }: { description?: string; testID?: string }) => (
    <div data-testid={testID}>{description}</div>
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
    error,
    label,
    testID,
  }: {
    children?: React.ReactNode;
    error?: string | null;
    label?: string;
    testID?: string;
  }) => (
    <label data-testid={testID}>
      <span>{label}</span>
      {children}
      {error ? <span data-testid={`${testID}-error`}>{error}</span> : null}
    </label>
  ),
  FormTextInput: function MockFormTextInput({
    editable,
    initialValue,
    onChangeText,
    onSubmitEditing,
    testID,
  }: {
    editable?: boolean;
    initialValue: string;
    onChangeText: (value: string) => void;
    onSubmitEditing?: () => void;
    testID: string;
  }) {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText(event.currentTarget.value),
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
        data-testid={testID}
        defaultValue={initialValue}
        disabled={editable === false}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
      />
    );
  },
}));

import { DaemonPasswordSheet } from "./daemon-password-sheet";

function renderSheet(visible = true) {
  return render(
    <DaemonPasswordSheet
      serverId={SERVER_ID}
      visible={visible}
      initialMode="set"
      onClose={mocks.onClose}
    />,
  );
}

function fillPasswords(value: string) {
  fireEvent.change(screen.getByTestId("daemon-password-new-input"), {
    target: { value },
  });
  fireEvent.change(screen.getByTestId("daemon-password-confirm-input"), {
    target: { value },
  });
}

beforeEach(() => {
  mocks.reset();
});

afterEach(() => {
  cleanup();
});

describe("DaemonPasswordSheet upstream AO70", () => {
  it("renders the confirmation and cancel controls and closes through cancel", () => {
    renderSheet();

    expect(screen.getByTestId("daemon-password-sheet")).not.toBeNull();
    expect(screen.getByTestId("daemon-password-submit-button").textContent).toBe("Set password");
    expect(screen.getByTestId("daemon-password-cancel-button").textContent).toBe("Cancel");

    fireEvent.click(screen.getByTestId("daemon-password-cancel-button"));

    expect(mocks.onClose).toHaveBeenCalledTimes(1);
  });

  it("disables the rendered inputs and actions during a pending save", async () => {
    let resolveSave!: (result: SaveResult) => void;
    mocks.client.setDaemonPassword.mockReturnValue(
      new Promise<SaveResult>((resolve) => {
        resolveSave = resolve;
      }),
    );
    renderSheet();
    fillPasswords("synthetic-password-123");

    await act(async () => {
      fireEvent.click(screen.getByTestId("daemon-password-submit-button"));
      await Promise.resolve();
    });

    expect(screen.getByTestId("daemon-password-new-input").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("daemon-password-confirm-input").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("daemon-password-cancel-button").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("daemon-password-submit-button").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("daemon-password-submit-button").textContent).toBe(
      "Setting password",
    );

    await act(async () => {
      resolveSave({ disconnectedSessionCount: 0 });
      await Promise.resolve();
    });
    expect(mocks.onClose).toHaveBeenCalledTimes(1);
  });

  it("shows a save failure, retries successfully, and remounts with empty fields after close", async () => {
    mocks.client.setDaemonPassword.mockRejectedValueOnce(new Error("Synthetic save failure"));
    renderSheet();
    fillPasswords("synthetic-password-123");

    await act(async () => {
      fireEvent.click(screen.getByTestId("daemon-password-submit-button"));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByTestId("daemon-password-submit-error").textContent).toBe(
        "Synthetic save failure",
      );
    });
    expect(screen.getByTestId("daemon-password-submit-button").hasAttribute("disabled")).toBe(
      false,
    );
    expect(mocks.onClose).not.toHaveBeenCalled();

    mocks.client.setDaemonPassword.mockResolvedValueOnce({ disconnectedSessionCount: 0 });
    await act(async () => {
      fireEvent.click(screen.getByTestId("daemon-password-submit-button"));
      await Promise.resolve();
    });
    expect(mocks.onClose).toHaveBeenCalledTimes(1);

    cleanup();
    const rendered = renderSheet(false);
    rendered.rerender(
      <DaemonPasswordSheet
        serverId={SERVER_ID}
        visible
        initialMode="set"
        onClose={mocks.onClose}
      />,
    );
    expect((screen.getByTestId("daemon-password-new-input") as HTMLInputElement).value).toBe("");
    expect((screen.getByTestId("daemon-password-confirm-input") as HTMLInputElement).value).toBe(
      "",
    );
  });
});
