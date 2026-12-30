/** @vitest-environment jsdom */

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonHelloRejection } from "@getpaseo/client/internal/daemon-client";

const SERVER_ID = "host-refusal-sheet-host";

const mocks = vi.hoisted(() => {
  const rejection: DaemonHelloRejection = {
    reason: "unsupported_auth",
    accepts: ["oauth"],
    message: "OAuth sign-in is required on this host.",
  };
  interface MockSnapshot {
    helloRejection: DaemonHelloRejection | null;
    helloRejectionEpisode: number;
    connectionEpoch: number;
    connectionStatus: "offline" | "online";
    lastError: string | null;
  }

  let snapshot: MockSnapshot = {
    helloRejection: rejection,
    helloRejectionEpisode: 7,
    connectionEpoch: 1,
    connectionStatus: "offline",
    lastError: null,
  };
  const listeners = new Set<() => void>();
  const runProbeCycleNow = vi.fn(async () => {
    snapshot = {
      ...snapshot,
      helloRejection: null,
      connectionEpoch: 2,
      connectionStatus: "online",
    };
    for (const listener of listeners) listener();
  });
  const runtimeStore = {
    getSnapshot: vi.fn((serverId: string) => (serverId === SERVER_ID ? snapshot : null)),
    subscribe: vi.fn((serverId: string, listener: () => void) => {
      if (serverId !== SERVER_ID) return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
    runProbeCycleNow,
  };
  const t = (key: string, options?: Record<string, string | number>) => {
    const translations: Record<string, string> = {
      "hostRefusal.updateRequired.title": "Update QianDaoLake to connect",
      "hostRefusal.updateRequired.unsupportedAuthDescription":
        "This host requires a sign-in method this version of QianDaoLake does not support.",
      "hostRefusal.shortStatus.updateRequired": "Update required",
      "hostRefusal.messageFromHost": `Message from ${String(options?.hostName)}: “${String(options?.message)}”`,
      "common.actions.dismiss": "Dismiss",
      "common.actions.retry": "Retry",
    };
    return translations[key] ?? key;
  };

  return {
    getSnapshot: (serverId: string) => (serverId === SERVER_ID ? snapshot : null),
    getRuntimeStore: () => runtimeStore,
    listeners,
    rejection,
    runProbeCycleNow,
    reset() {
      snapshot = {
        helloRejection: rejection,
        helloRejectionEpisode: 7,
        connectionEpoch: 1,
        connectionStatus: "offline",
        lastError: null,
      };
      listeners.clear();
      runProbeCycleNow.mockClear();
    },
    t,
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mocks.t }),
}));

vi.mock("react-native", () => ({
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));

interface MockTheme {
  spacing: Record<number, number>;
  fontSize: Record<number, number>;
  borderRadius: Record<number, number>;
  colors: Record<string, string>;
}

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: MockTheme) => object) =>
      factory({
        spacing: new Proxy({}, { get: () => 0 }),
        fontSize: new Proxy({}, { get: () => 14 }),
        borderRadius: new Proxy({}, { get: () => 0 }),
        colors: new Proxy({}, { get: () => "#000" }),
      }),
  },
  withUnistyles: (component: React.ComponentType) => component,
}));

vi.mock("lucide-react-native/icons/triangle-alert", () => ({ default: () => null }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/constants/platform", () => ({ getIsElectron: () => false, isWeb: true }));
vi.mock("@/components/headers/header-toggle-button", () => ({ HeaderToggleButton: () => null }));
vi.mock("@/components/ui/icon-button-chrome", () => ({ iconButtonChromeGlyphSize: () => 20 }));
vi.mock("@/components/ui/alert", () => ({ Alert: () => null }));
vi.mock("@/components/ui/form-field", () => ({ Field: () => null, FormTextInput: () => null }));
vi.mock("@/hosts/host-refusal-alert", () => ({ useHostRefusalAction: () => vi.fn() }));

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
    onClose,
    testID,
    visible,
  }: {
    children?: React.ReactNode;
    footer?: React.ReactNode;
    header?: { title: string; subtitle?: React.ReactNode };
    onClose: () => void;
    testID?: string;
    visible: boolean;
  }) =>
    visible ? (
      <div role="dialog" aria-label={header?.title} data-testid={testID}>
        <div data-testid="host-refusal-sheet-header">{header?.subtitle}</div>
        <button type="button" data-testid="host-refusal-sheet-modal-close" onClick={onClose}>
          Close sheet
        </button>
        {children}
        {footer}
      </div>
    ) : null,
}));

vi.mock("@/runtime/host-runtime", async () => {
  const ReactModule = await import("react");
  return {
    getHostRuntimeStore: mocks.getRuntimeStore,
    useHostConfirmation: () => ({ pending: null }),
    useHostMutations: () => ({ submitHostPassword: vi.fn() }),
    useHostRuntimeHelloRejection: (serverId: string) =>
      mocks.getSnapshot(serverId)?.helloRejection ?? null,
    useHostRuntimeSnapshot: (serverId: string) =>
      ReactModule.useSyncExternalStore(
        (listener: () => void) => mocks.getRuntimeStore().subscribe(serverId, listener),
        () => mocks.getSnapshot(serverId),
        () => mocks.getSnapshot(serverId),
      ),
    useHosts: () => [{ serverId: SERVER_ID, label: "Production host" }],
  };
});

import {
  registerActiveRefusalHost,
  resetHostRefusalSheetState,
  useHostRefusalSheetStore,
} from "@/hosts/host-refusal-sheet-state";
import { HostRefusalSheetHost } from "@/hosts/host-refusal-sheet";

let unregisterActiveHost: (() => void) | null = null;

beforeEach(() => {
  resetHostRefusalSheetState();
  mocks.reset();
  unregisterActiveHost = registerActiveRefusalHost(SERVER_ID);
});

afterEach(() => {
  unregisterActiveHost?.();
  unregisterActiveHost = null;
  cleanup();
  resetHostRefusalSheetState();
});

describe("HostRefusalSheetHost upstream AO70", () => {
  it("mounts the refusal reason and recovery guidance with retry and dismiss actions", () => {
    render(<HostRefusalSheetHost />);

    expect(screen.getByTestId("host-refusal-sheet")).not.toBeNull();
    expect(screen.getByRole("dialog", { name: "Update QianDaoLake to connect" })).not.toBeNull();
    expect(screen.getByTestId("host-refusal-sheet-host").textContent).toBe("Production host");
    expect(screen.getByTestId("host-refusal-sheet-description").textContent).toBe(
      "This host requires a sign-in method this version of QianDaoLake does not support.",
    );
    expect(screen.getByTestId("host-refusal-sheet-host-message").textContent).toBe(
      "Message from Production host: “OAuth sign-in is required on this host.”",
    );
    expect(screen.getByTestId("host-refusal-sheet-primary-action").textContent).toBe("Retry");
    expect(screen.getByTestId("host-refusal-sheet-dismiss").textContent).toBe("Dismiss");
  });

  it("retries the refused host and closes the mounted sheet when the host comes online", async () => {
    render(<HostRefusalSheetHost />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("host-refusal-sheet-primary-action"));
      await Promise.resolve();
    });

    expect(mocks.runProbeCycleNow).toHaveBeenCalledTimes(1);
    expect(mocks.runProbeCycleNow).toHaveBeenCalledWith(SERVER_ID, { clearRefusals: true });
    await waitFor(() => expect(screen.queryByTestId("host-refusal-sheet")).toBeNull());
  });

  it("closes from the sheet dismiss action and records the refused episode as dismissed", () => {
    render(<HostRefusalSheetHost />);

    fireEvent.click(screen.getByTestId("host-refusal-sheet-dismiss"));

    expect(screen.queryByTestId("host-refusal-sheet")).toBeNull();
    expect(useHostRefusalSheetStore.getState().dismissedEpisodes).toEqual({ [SERVER_ID]: 7 });
  });
});
