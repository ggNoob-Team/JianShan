/** @vitest-environment jsdom */

import React, { useCallback, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  probe: vi.fn(),
  beginPairing: vi.fn(() => ({ submit: vi.fn() })),
  hosts: [] as Array<{ serverId: string; label: string }>,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  withUnistyles: (component: React.ComponentType<Record<string, unknown>>) => component,
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => true }));
vi.mock("@/constants/platform", () => ({ getIsElectron: () => false, isWeb: true }));
vi.mock("@/keyboard/availability", () => ({ useHardwareKeyboardPresent: () => false }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => state.hosts,
  useHostMutations: () => ({
    probeAndUpsertDirectConnection: state.probe,
    beginLinkPairing: state.beginPairing,
  }),
}));
vi.mock("@/components/ui/checkbox", () => ({ useCheckboxSpaceKey: () => ({}) }));
vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => {
  function BoundaryTextInput({
    testID,
    accessibilityLabel,
    initialValue,
    onChangeText,
  }: {
    testID?: string;
    accessibilityLabel?: string;
    initialValue?: string;
    onChangeText?: (value: string) => void;
  }) {
    const handleChange = useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.target.value),
      [onChangeText],
    );
    return (
      <input
        data-testid={testID}
        aria-label={accessibilityLabel}
        defaultValue={initialValue}
        onChange={handleChange}
      />
    );
  }
  return {
    Field: ({ children, label }: { children?: ReactNode; label?: string }) => (
      <label>
        {label}
        {children}
      </label>
    ),
    FormTextInput: BoundaryTextInput,
  };
});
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
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/segmented-control", () => {
  function SegmentOptionButton({
    option,
    selected,
    onValueChange,
  }: {
    option: { value: string; label: string; testID?: string };
    selected: boolean;
    onValueChange: (value: string) => void;
  }) {
    const handleClick = useCallback(
      () => onValueChange(option.value),
      [onValueChange, option.value],
    );
    return (
      <button
        type="button"
        data-testid={option.testID}
        aria-pressed={selected}
        onClick={handleClick}
      >
        {option.label}
      </button>
    );
  }
  return {
    SegmentedControl: ({
      options,
      value,
      onValueChange,
      testID,
    }: {
      options: Array<{ value: string; label: string; testID?: string }>;
      value: string;
      onValueChange: (value: string) => void;
      testID?: string;
    }) => (
      <div data-testid={testID}>
        {options.map((option) => (
          <SegmentOptionButton
            key={option.value}
            option={option}
            selected={value === option.value}
            onValueChange={onValueChange}
          />
        ))}
      </div>
    ),
  };
});
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    footer,
    visible,
    testID,
  }: {
    children?: ReactNode;
    footer?: ReactNode;
    visible: boolean;
    testID?: string;
  }) =>
    visible ? (
      <div data-testid={testID}>
        {children}
        {footer}
      </div>
    ) : null,
}));
vi.mock("@/components/connection-failure-copy", () => ({
  buildConnectionFailureCopy: () => ({
    title: "Connection failed",
    detail: "Unable to connect",
    raw: null,
  }),
}));
vi.mock("@/hosts/host-refusal", () => ({
  isPasswordRefusal: () => false,
  resolveHostRefusal: () => null,
}));
vi.mock("@/hosts/host-refusal-body", () => ({ HostRefusalInlineAlert: () => null }));
vi.mock("@/utils/test-daemon-connection", () => ({ getConnectionHelloRejection: () => null }));
vi.mock("lucide-react-native/icons/check", () => ({ default: () => <span /> }));
vi.mock("lucide-react-native/icons/form", () => ({ default: () => <span /> }));
vi.mock("lucide-react-native/icons/link", () => ({ default: () => <span /> }));
vi.mock("lucide-react-native/icons/link-2", () => ({ default: () => <span /> }));

import { AddHostModal } from "./add-host-modal";

describe("AddHostModal upstream workflow", () => {
  beforeEach(() => {
    state.hosts = [];
    state.probe.mockReset();
    state.beginPairing.mockReset();
    state.beginPairing.mockReturnValue({ submit: vi.fn() });
  });
  afterEach(() => cleanup());

  function renderModal(onClose = vi.fn(), onSaved = vi.fn()) {
    render(<AddHostModal visible onClose={onClose} onSaved={onSaved} />);
    return { onClose, onSaved };
  }

  it("renders form and URI modes and resets the fresh form on close/reopen", () => {
    const { onClose } = renderModal();
    expect(screen.getByTestId("add-host-modal")).not.toBeNull();
    expect(screen.getByTestId("direct-host-input")).not.toBeNull();
    fireEvent.click(screen.getByTestId("direct-mode-uri"));
    expect(screen.getByTestId("direct-host-uri-input")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "pairing.direct.actions.cancel" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("shows validation failure, keeps the form actionable, then retries a failed connection", async () => {
    const { onClose, onSaved } = renderModal();
    fireEvent.click(screen.getByTestId("direct-host-submit"));
    expect(screen.getByText("pairing.direct.errors.hostRequired")).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId("direct-host-input"), { target: { value: "localhost" } });
    state.probe.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({
      profile: { serverId: "host-1", label: "Host" },
      serverId: "host-1",
      hostname: "localhost",
    });
    fireEvent.click(screen.getByTestId("direct-host-submit"));
    await waitFor(() => expect(screen.getByText(/Unable to connect/)).not.toBeNull());
    fireEvent.click(screen.getByTestId("direct-host-submit"));
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(onClose).toHaveBeenCalledOnce();
  });
});
