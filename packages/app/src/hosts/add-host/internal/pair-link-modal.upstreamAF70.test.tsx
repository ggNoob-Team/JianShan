/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { HostProfile } from "@/types/host-connection";
import { i18n } from "@/i18n/i18next";
import { PairLinkModal } from "./pair-link-modal";

interface PairingResult {
  status: "connected";
  profile: HostProfile;
  serverId: string;
  hostname: string | null;
}

const state = vi.hoisted(() => ({
  submit: vi.fn<(link: string, password?: string) => Promise<PairingResult>>(),
  beginLinkPairing: vi.fn(),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [],
  useHostMutations: () => ({ beginLinkPairing: state.beginLinkPairing }),
}));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => true,
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: Record<string, unknown>) => Record<string, unknown>) =>
      factory({
        colors: {
          foregroundMuted: "#777",
          border: "#ccc",
          surface2: "#eee",
          foreground: "#111",
          accentForeground: "#fff",
        },
        fontSize: { base: 14, sm: 12 },
        fontWeight: { medium: "500" },
        spacing: { 1: 4, 2: 8, 3: 12, 4: 16 },
        borderRadius: { lg: 8, md: 6 },
        opacity: { 50: 0.5 },
      }),
  },
  withUnistyles: <T,>(component: T) => component,
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    disabled,
    onPress,
    testID,
  }: {
    children: ReactNode;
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
  }: {
    children: ReactNode;
    error?: string | null;
    label: string;
  }) => (
    <label>
      <span>{label}</span>
      {children}
      {error ? <span role="alert">{error}</span> : null}
    </label>
  ),
  FormTextInput: React.forwardRef(function TestFormTextInput(
    {
      initialValue,
      onChangeText,
      testID,
    }: {
      initialValue?: string;
      onChangeText?: (value: string) => void;
      testID?: string;
    },
    ref: React.ForwardedRef<{ replaceText: (value: string) => void }>,
  ) {
    const inputRef = React.useRef<HTMLInputElement>(null);
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.currentTarget.value),
      [onChangeText],
    );
    React.useImperativeHandle(ref, () => ({
      replaceText: (value) => {
        if (inputRef.current) inputRef.current.value = value;
      },
    }));
    return (
      <input
        ref={inputRef}
        data-testid={testID}
        defaultValue={initialValue}
        onChange={handleChange}
      />
    );
  }),
}));

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    onClose,
    testID,
    visible,
  }: {
    children: ReactNode;
    onClose: () => void;
    testID: string;
    visible: boolean;
  }) =>
    visible ? (
      <section data-testid={testID}>
        <button type="button" data-testid="pair-link-modal-close" onClick={onClose}>
          close
        </button>
        {children}
      </section>
    ) : null,
}));

vi.mock("@/hosts/host-refusal-body", () => ({
  HostRefusalInlineAlert: () => null,
}));

function profile(serverId: string): HostProfile {
  return {
    serverId,
    label: "Paired host",
    appearance: {
      color: "blue",
      badgeDisplay: "name",
    },
    lifecycle: {},
    connections: [],
    preferredConnectionId: null,
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T00:00:00.000Z",
  };
}

function renderModal(input?: Partial<React.ComponentProps<typeof PairLinkModal>>) {
  const props: React.ComponentProps<typeof PairLinkModal> = {
    visible: true,
    onClose: vi.fn(),
    onCancel: vi.fn(),
    onSaved: vi.fn(),
    ...input,
  };
  return render(
    <I18nextProvider i18n={i18n}>
      <PairLinkModal {...props} />
    </I18nextProvider>,
  );
}

beforeEach(() => {
  state.submit.mockReset();
  state.beginLinkPairing.mockReset();
  state.beginLinkPairing.mockReturnValue({ submit: state.submit });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PairLinkModal", () => {
  it("renders the pairing input and corrects invalid input before submitting a valid link", async () => {
    state.submit.mockResolvedValue({
      status: "connected",
      profile: profile("srv-paired"),
      serverId: "srv-paired",
      hostname: "paired.example",
    });
    const onSaved = vi.fn();
    renderModal({ onSaved });

    const input = screen.getByTestId("pair-link-input");
    expect(input).toEqual(expect.anything());
    fireEvent.change(input, { target: { value: "not a pairing link" } });
    fireEvent.click(screen.getByTestId("pair-link-submit"));

    expect(state.submit).not.toHaveBeenCalled();
    const invalidOfferError = screen.getByRole("alert");
    expect(invalidOfferError.textContent).toBe(i18n.t("pairing.link.errors.missingOffer"));
    expect(invalidOfferError.getAttribute("aria-hidden")).toBeNull();

    fireEvent.change(input, {
      target: { value: "  relay://relay.example:443/srv-paired?key=AAAA&ssl=true  " },
    });
    fireEvent.click(screen.getByTestId("pair-link-submit"));

    await waitFor(() =>
      expect(state.submit).toHaveBeenCalledWith(
        "relay://relay.example:443/srv-paired?key=AAAA&ssl=true",
        undefined,
      ),
    );
    expect(onSaved).toHaveBeenCalledWith({
      profile: expect.objectContaining({ serverId: "srv-paired" }),
      serverId: "srv-paired",
      hostname: "paired.example",
      isNewHost: true,
    });
  });

  it("cancels and closes through their separate actions", () => {
    const onClose = vi.fn();
    const onCancel = vi.fn();
    renderModal({ onClose, onCancel });

    fireEvent.click(screen.getByTestId("pair-link-cancel"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("pair-link-modal-close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("resets the entered link after closing and reopening the modal", () => {
    const onClose = vi.fn();
    const { rerender } = renderModal({ onClose });
    const input = screen.getByTestId("pair-link-input");
    fireEvent.change(input, { target: { value: "relay://relay.example:443/srv-a?key=AAAA" } });
    fireEvent.click(screen.getByTestId("pair-link-modal-close"));

    rerender(
      <I18nextProvider i18n={i18n}>
        <PairLinkModal visible onClose={onClose} />
      </I18nextProvider>,
    );

    expect((screen.getByTestId("pair-link-input") as HTMLInputElement).value).toBe("");
  });

  it("keeps the modal recoverable after a failed submit", async () => {
    const onSaved = vi.fn();
    state.submit.mockRejectedValueOnce(new Error("pairing service unavailable"));
    renderModal({ onSaved });

    fireEvent.change(screen.getByTestId("pair-link-input"), {
      target: { value: "relay://relay.example:443/srv-a?key=AAAA" },
    });
    fireEvent.click(screen.getByTestId("pair-link-submit"));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("pairing service unavailable"),
    );
    expect(onSaved).not.toHaveBeenCalled();
    expect((screen.getByTestId("pair-link-submit") as HTMLButtonElement).disabled).toBe(false);

    state.submit.mockResolvedValueOnce({
      status: "connected",
      profile: profile("srv-recovered"),
      serverId: "srv-recovered",
      hostname: "recovered.example",
    });
    fireEvent.click(screen.getByTestId("pair-link-submit"));

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(state.submit).toHaveBeenCalledTimes(2);
  });
});
