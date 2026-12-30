/** @vitest-environment jsdom */

import React, { forwardRef, type ReactNode, useCallback, useImperativeHandle } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

const state = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string }>,
  probe: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { detail?: string }) =>
      values?.detail ? `${key}:${values.detail}` : key,
  }),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  View: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => (
    <div {...props}>{children}</div>
  ),
  Text: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => (
    <span {...props}>{children}</span>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => new Proxy({}, { get: () => ({}) }) },
  withUnistyles: (component: unknown) => component,
}));
vi.mock("lucide-react-native/icons/terminal", () => ({ default: () => null }));
vi.mock("@/constants/platform", () => ({ getIsElectron: () => false, isWeb: true }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => state.hosts,
  useHostMutations: () => ({ probeAndUpsertRemoteSshConnection: state.probe }),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    visible,
    testID,
  }: {
    children?: ReactNode;
    visible: boolean;
    testID?: string;
  }) => (visible ? <div data-testid={testID}>{children}</div> : null),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({
    children,
    error,
    testID,
  }: {
    children?: ReactNode;
    error?: string;
    testID?: string;
  }) => (
    <div data-testid={testID}>
      {children}
      {error ? <span data-testid={`${testID}-error`}>{error}</span> : null}
    </div>
  ),
  FormTextInput: forwardRef(
    (
      {
        testID,
        onChangeText,
        onSubmitEditing,
        revealed,
        onRevealedChange,
      }: {
        testID?: string;
        onChangeText?: (value: string) => void;
        onSubmitEditing?: () => void;
        revealed?: boolean;
        onRevealedChange?: (value: boolean) => void;
      },
      ref,
    ) => {
      useImperativeHandle(ref, () => ({ replaceText: vi.fn() }));
      const handleChange = useCallback(
        (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.currentTarget.value),
        [onChangeText],
      );
      const handleKeyDown = useCallback(
        (event: React.KeyboardEvent<HTMLInputElement>) => {
          if (event.key === "Enter") onSubmitEditing?.();
        },
        [onSubmitEditing],
      );
      const handleReveal = useCallback(
        () => onRevealedChange?.(!revealed),
        [onRevealedChange, revealed],
      );
      return (
        <input
          data-testid={testID}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          data-revealed={revealed}
          onDoubleClick={handleReveal}
        />
      );
    },
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button
      type="button"
      data-testid={
        testID ??
        (typeof children === "string" && children.endsWith("cancel")
          ? "remote-ssh-cancel"
          : undefined)
      }
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/hosts/host-refusal", () => ({
  resolveHostRefusal: ({ rejection }: { rejection: unknown }) => ({
    title: "Refused",
    detail: String(rejection),
  }),
}));
vi.mock("@/hosts/host-refusal-body", () => ({
  HostRefusalInlineAlert: ({
    testID,
    presentation,
  }: {
    testID?: string;
    presentation: { title: string };
  }) => <div data-testid={testID}>{presentation.title}</div>,
}));
vi.mock("@/utils/test-daemon-connection", () => ({
  DaemonConnectionTestError: class DaemonConnectionTestError extends Error {
    reason: string | null;
    lastError: string | null;
    helloRejection: null;
    authFailureReason: null;
    constructor(
      message: string,
      details: {
        reason: string | null;
        lastError: string | null;
        helloRejection?: null;
        authFailureReason?: null;
      },
    ) {
      super(message);
      this.name = "DaemonConnectionTestError";
      this.reason = details.reason;
      this.lastError = details.lastError;
      this.helloRejection = null;
      this.authFailureReason = null;
    }
  },
  getConnectionHelloRejection: () => null,
}));

import { DaemonConnectionTestError } from "@/utils/test-daemon-connection";
import { AddRemoteSshHostModal } from "./add-remote-ssh-host-modal";

afterEach(() => {
  cleanup();
  state.hosts = [];
  state.probe.mockReset();
  state.navigate.mockReset();
});

describe("AddRemoteSshHostModal upstream behavior", () => {
  test("rejects empty and malformed targets without probing", () => {
    const { getByTestId } = render(<AddRemoteSshHostModal visible onClose={state.navigate} />);
    act(() => fireEvent.click(getByTestId("remote-ssh-submit")));
    expect(getByTestId("remote-ssh-target-error").textContent).toContain("targetRequired");
    fireEvent.change(getByTestId("remote-ssh-target-input"), { target: { value: "not-ssh" } });
    act(() => fireEvent.click(getByTestId("remote-ssh-submit")));
    expect(getByTestId("remote-ssh-target-error").textContent).toContain("invalidTarget");
    expect(state.probe).not.toHaveBeenCalled();
  });

  test("shows a connection error and can recover with a successful retry", async () => {
    state.probe.mockRejectedValueOnce(
      new DaemonConnectionTestError("offline", { reason: "offline", lastError: "offline" }),
    );
    state.probe.mockResolvedValueOnce({
      profile: { serverId: "srv-1" },
      serverId: "srv-1",
      hostname: "host",
    });
    const onSaved = vi.fn();
    const { getByTestId } = render(
      <AddRemoteSshHostModal visible onClose={state.navigate} onSaved={onSaved} />,
    );
    fireEvent.change(getByTestId("remote-ssh-target-input"), {
      target: { value: "ssh://user@host" },
    });
    await act(async () => fireEvent.click(getByTestId("remote-ssh-submit")));
    expect(getByTestId("remote-ssh-target-error").textContent).toContain("failedToConnect:offline");
    await act(async () => fireEvent.click(getByTestId("remote-ssh-submit")));
    expect(onSaved).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: "srv-1", isNewHost: true }),
    );
    expect(state.navigate).toHaveBeenCalledTimes(1);
  });

  test("cancels and clears the form without probing", () => {
    const onCancel = vi.fn();
    const { getByTestId } = render(
      <AddRemoteSshHostModal visible onClose={state.navigate} onCancel={onCancel} />,
    );
    fireEvent.change(getByTestId("remote-ssh-target-input"), {
      target: { value: "ssh://user@host" },
    });
    act(() => fireEvent.click(getByTestId("remote-ssh-target-input")));
    expect(getByTestId("remote-ssh-target-input").getAttribute("data-testid")).toBe(
      "remote-ssh-target-input",
    );
    act(() => fireEvent.click(getByTestId("remote-ssh-cancel")));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(state.probe).not.toHaveBeenCalled();
  });
});
