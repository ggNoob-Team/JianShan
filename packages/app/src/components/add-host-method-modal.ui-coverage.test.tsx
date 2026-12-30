/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { AddHostMethodModal } from "@/hosts/add-host/internal/add-host-method-modal";

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    header,
    onClose,
    testID,
    visible,
  }: {
    children?: React.ReactNode;
    header?: { title?: string };
    onClose: () => void;
    testID?: string;
    visible: boolean;
  }) =>
    visible
      ? React.createElement(
          "section",
          { "data-testid": testID },
          React.createElement("h1", null, header?.title),
          React.createElement("button", { type: "button", onClick: onClose }, "Close sheet"),
          children,
        )
      : null,
}));
vi.mock("@/constants/build-profile", () => ({ isFdroidBuild: false }));
vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/utils/harmony-shell", () => ({ hasHarmonyQrScanner: () => false }));
vi.mock("@/desktop/host", () => ({ isElectronRuntime: () => false }));

void testI18n;

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderModal(overrides: Partial<React.ComponentProps<typeof AddHostMethodModal>> = {}) {
  const props = {
    visible: true,
    onClose: vi.fn(),
    onDirectConnection: vi.fn(),
    onRemoteSsh: vi.fn(),
    onScanQr: vi.fn(),
    onPasteLink: vi.fn(),
    ...overrides,
  };
  render(<AddHostMethodModal {...props} />);
  return props;
}

describe("add host method modal", () => {
  it("hides its choices until opened and exposes the translated connection methods", () => {
    const props = renderModal({ visible: false });
    expect(screen.queryByTestId("add-host-method-modal")).toBeNull();

    cleanup();
    renderModal();
    expect(screen.getByRole("heading", { name: "Add connection" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Direct connection" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Paste pairing link" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Remote SSH" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Scan QR code" })).toBeNull();
    expect(props.onDirectConnection).not.toHaveBeenCalled();
  });

  it("routes direct and pairing-link choices and lets the sheet owner close it", () => {
    const props = renderModal();

    fireEvent.click(screen.getByRole("button", { name: "Direct connection" }));
    fireEvent.click(screen.getByRole("button", { name: "Paste pairing link" }));
    fireEvent.click(screen.getByRole("button", { name: "Close sheet" }));

    expect(props.onDirectConnection).toHaveBeenCalledTimes(1);
    expect(props.onPasteLink).toHaveBeenCalledTimes(1);
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onRemoteSsh).not.toHaveBeenCalled();
    expect(props.onScanQr).not.toHaveBeenCalled();
  });
});
