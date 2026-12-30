/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface ScanState {
  status: "scanning" | "pairing" | "stopped";
  error: string | null;
  helloRejection?: null;
  hostName?: string;
}

interface MockTheme {
  borderRadius: Record<string, number>;
  colors: {
    palette: { blue: Record<number, string> };
    [key: string]: string | { blue: Record<number, string> };
  };
  fontSize: Record<string, number>;
  fontWeight: Record<string, string>;
  spacing: Record<number, number>;
}

const mocks = vi.hoisted(() => {
  let state: ScanState = { status: "scanning", error: null };
  let permissionGranted = true;
  const listeners = new Set<() => void>();
  const scan = vi.fn((_link: string) => {
    state = { status: "stopped", error: "Synthetic camera pairing failure", hostName: "host" };
    for (const listener of listeners) listener();
  });
  const scanAgain = vi.fn(() => {
    state = { status: "scanning", error: null };
    for (const listener of listeners) listener();
  });
  const close = vi.fn();
  const requestPermission = vi.fn(async () => ({ granted: true }));
  return {
    close,
    getState: () => state,
    requestPermission,
    setPermissionGranted(value: boolean) {
      permissionGranted = value;
    },
    getPermissionGranted: () => permissionGranted,
    reset() {
      permissionGranted = true;
      state = { status: "scanning", error: null };
      listeners.clear();
      scan.mockClear();
      scanAgain.mockClear();
      close.mockClear();
      requestPermission.mockClear();
    },
    scan,
    scanAgain,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const translations: Record<string, string> = {
        "pairing.scan.cameraPermissionTitle": "Camera permission required",
        "pairing.scan.cameraPermissionBody": "Allow camera access to scan a pairing code.",
        "pairing.scan.grantPermission": "Grant permission",
        "pairing.scan.pairing": "Pairing…",
        "pairing.connectionMethods.scanQr.title": "Scan again",
        "common.actions.back": "Back",
      };
      return translations[key] ?? key;
    },
  }),
}));
vi.mock("react-native", () => ({
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    absoluteFill: {},
    create: (factory: (theme: MockTheme) => object) =>
      factory({
        borderRadius: new Proxy({}, { get: () => 0 }),
        colors: new Proxy(
          { palette: { blue: new Proxy({}, { get: () => "#000" }) } },
          { get: (target, key: string) => (key === "palette" ? target.palette : "#000") },
        ),
        fontSize: new Proxy({}, { get: () => 14 }),
        fontWeight: new Proxy({}, { get: () => "400" }),
        spacing: new Proxy({}, { get: () => 0 }),
      }),
  },
}));
vi.mock("expo-camera", () => ({
  CameraView: function MockCameraView({
    onBarcodeScanned,
  }: {
    onBarcodeScanned: (result: { data: string }) => void;
  }) {
    const handleClick = React.useCallback(
      () => onBarcodeScanned({ data: "synthetic-link" }),
      [onBarcodeScanned],
    );
    return (
      <button type="button" data-testid="camera-view" onClick={handleClick}>
        Camera
      </button>
    );
  },
  useCameraPermissions: () => [{ granted: mocks.getPermissionGranted() }, mocks.requestPermission],
}));
vi.mock("@/constants/platform", () => ({ getIsElectron: () => false, isWeb: false }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ importConnectionLink: vi.fn() }),
}));
vi.mock("@/hosts/host-refusal", () => ({
  resolveHostRefusal: () => ({
    title: "Pairing refused",
    description: null,
    hostMessage: null,
    primaryAction: { kind: "retry" },
  }),
}));
vi.mock("@/hosts/host-refusal-body", () => ({ HostRefusalBody: () => null }));
vi.mock("@/components/ui/button", () => ({
  Button: ({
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
vi.mock("./pair-link-modal", () => ({ PairLinkModal: () => null }));
vi.mock("./pair-scan-model", () => ({
  openPairScan: () => ({
    close: mocks.close,
    getState: mocks.getState,
    scan: mocks.scan,
    scanAgain: mocks.scanAgain,
    subscribe: mocks.subscribe,
    closePassword: vi.fn(),
  }),
}));

import { PairScanContent } from "./scan";

beforeEach(() => mocks.reset());
afterEach(() => cleanup());

describe("PairScanContent upstream AO70 Wave260", () => {
  it("shows a visible permission request and requests permission without opening a camera", () => {
    mocks.setPermissionGranted(false);
    render(<PairScanContent onConnected={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByText("Camera permission required")).not.toBeNull();
    fireEvent.click(screen.getByText("Grant permission"));
    expect(mocks.requestPermission).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("camera-view")).toBeNull();
  });

  it("shows scan failure and recovers through the visible Scan again action", async () => {
    render(<PairScanContent onConnected={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByTestId("camera-view")).not.toBeNull();

    fireEvent.click(screen.getByTestId("camera-view"));
    await waitFor(() =>
      expect(screen.getByText("Synthetic camera pairing failure")).not.toBeNull(),
    );
    expect(mocks.scan).toHaveBeenCalledWith("synthetic-link");

    fireEvent.click(screen.getByTestId("pair-scan-again"));
    await waitFor(() => expect(screen.queryByText("Synthetic camera pairing failure")).toBeNull());
    expect(mocks.scanAgain).toHaveBeenCalledTimes(1);
  });

  it("closes the in-memory scan model on unmount without connecting a host", () => {
    const onConnected = vi.fn();
    const rendered = render(<PairScanContent onConnected={onConnected} onClose={vi.fn()} />);
    rendered.unmount();

    expect(mocks.close).toHaveBeenCalledTimes(1);
    expect(onConnected).not.toHaveBeenCalled();
  });
});
