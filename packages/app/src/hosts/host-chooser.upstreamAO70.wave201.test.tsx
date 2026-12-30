/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultHostAppearance } from "./appearance";
import type { HostProfile } from "@/types/host-connection";

interface SessionState {
  sessions: Record<string, { serverInfo?: { machineKind?: string | null } }>;
}

interface SearchFieldProps {
  onChangeText: (value: string) => void;
  testID?: string;
  value: string;
}

interface SearchFieldHandle {
  focus(): void;
  replaceText(value: string): void;
}

interface MockTheme {
  borderRadius: Record<string, number>;
  colors: Record<string, string>;
  fontSize: Record<string, number>;
  fontWeight: Record<string, string>;
  shadow: Record<string, object>;
  spacing: Record<number, number>;
}

const HOST_ONE: HostProfile = {
  serverId: "synthetic-host-one",
  label: "Synthetic Alpha",
  appearance: defaultHostAppearance(),
  lifecycle: {},
  connections: [],
  preferredConnectionId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const HOST_TWO: HostProfile = {
  ...HOST_ONE,
  serverId: "synthetic-host-two",
  label: "Synthetic Beta",
};

const mocks = vi.hoisted(() => {
  const addHost = vi.fn();
  const refreshActiveLatencies = vi.fn();
  const sessionState: SessionState = { sessions: {} };
  let hosts: HostProfile[] = [];
  return {
    addHost,
    getHosts: () => hosts,
    refreshActiveLatencies,
    reset() {
      hosts = [];
      addHost.mockReset();
      refreshActiveLatencies.mockReset();
    },
    setHosts(nextHosts: HostProfile[]) {
      hosts = nextHosts;
    },
    sessionState,
  };
});

vi.mock("react-native", () => ({
  Pressable: function MockPressable({
    accessibilityLabel,
    children,
    disabled,
    onPress,
    role,
    testID,
  }: {
    accessibilityLabel?: string;
    children?: React.ReactNode;
    disabled?: boolean;
    onPress?: () => void;
    role?: string;
    testID?: string;
  }) {
    return (
      <button
        type="button"
        aria-label={accessibilityLabel}
        data-testid={testID}
        disabled={disabled}
        role={role}
        onClick={onPress}
      >
        {children}
      </button>
    );
  },
  ScrollView: React.forwardRef(function MockScrollView(
    { children }: { children?: React.ReactNode },
    ref: React.ForwardedRef<{ scrollTo(): void }>,
  ) {
    React.useImperativeHandle(ref, () => ({ scrollTo: () => undefined }), []);
    return <div>{children}</div>;
  }),
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  View: ({
    children,
    role,
    testID,
  }: {
    children?: React.ReactNode;
    role?: string;
    testID?: string;
  }) => (
    <div data-testid={testID} role={role}>
      {children}
    </div>
  ),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    absoluteFill: {},
    create: (factory: (theme: MockTheme) => object) =>
      factory({
        colors: new Proxy({}, { get: () => "#000" }),
        borderRadius: new Proxy({}, { get: () => 0 }),
        shadow: { lg: {} },
        fontWeight: new Proxy({}, { get: () => "400" }),
        spacing: new Proxy({}, { get: () => 0 }),
        fontSize: new Proxy({}, { get: () => 14 }),
      }),
  },
}));

vi.mock("@/components/ui/modal", () => ({
  Modal: ({
    children,
    testID,
    visible,
  }: {
    children?: React.ReactNode;
    testID?: string;
    visible: boolean;
  }) => (visible ? <div data-testid={testID}>{children}</div> : null),
}));

vi.mock("@/components/ui/search-field", () => ({
  SearchField: React.forwardRef(function MockSearchField(
    { onChangeText, testID, value }: SearchFieldProps,
    ref: React.ForwardedRef<SearchFieldHandle>,
  ) {
    const inputRef = React.useRef<HTMLInputElement | null>(null);
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText(event.currentTarget.value),
      [onChangeText],
    );
    React.useImperativeHandle(
      ref,
      () => ({
        focus: () => inputRef.current?.focus(),
        replaceText: (nextValue: string) => {
          if (inputRef.current) inputRef.current.value = nextValue;
        },
      }),
      [],
    );
    return <input ref={inputRef} data-testid={testID} value={value} onChange={handleChange} />;
  }),
}));

vi.mock("@/components/ui/scroll-active-option", () => ({
  scrollActiveOptionIntoView: () => undefined,
}));
vi.mock("@/components/host-status-dot", () => ({ HostStatusDot: () => null }));
vi.mock("@/hosts/host-icon", () => ({
  HostConnectionLine: () => <span>synthetic connection</span>,
  HostIconGlyph: () => null,
  HostLatencyLabel: () => <span>synthetic latency</span>,
}));
vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useLocalDaemonServerId: () => null }));
vi.mock("@/hosts/add-host", () => ({ useOpenAddHost: () => mocks.addHost }));
vi.mock("@/lib/overlay-root", () => ({
  OverlayLayerProvider: ({ children }: { children?: React.ReactNode }) => children,
  useGlobalOverlayLayer: () => 0,
}));
vi.mock("@/keyboard", () => ({ useOverlayRegistration: () => ({ ref: null }) }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ refreshActiveLatencies: mocks.refreshActiveLatencies }),
  useHosts: () => mocks.getHosts(),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: <T,>(selector: (state: SessionState) => T): T => selector(mocks.sessionState),
}));

import { HostChooserModal, useHostChooser } from "./host-chooser";

function HostChooserHarness({
  filter,
  onChooseHost,
  onDismiss,
  onNoHosts,
  requireExplicitChoice,
}: {
  filter?: (host: HostProfile) => boolean;
  onChooseHost: (serverId: string) => void;
  onDismiss?: () => void;
  onNoHosts?: () => void;
  requireExplicitChoice?: boolean;
}) {
  const chooseHost = useHostChooser();
  const handleOpen = React.useCallback(() => {
    chooseHost({
      filter,
      onChooseHost,
      onDismiss,
      onNoHosts,
      requireExplicitChoice,
      title: "Synthetic host chooser",
    });
  }, [chooseHost, filter, onChooseHost, onDismiss, onNoHosts, requireExplicitChoice]);
  return (
    <>
      <button type="button" data-testid="open-host-chooser" onClick={handleOpen}>
        Open chooser
      </button>
      <HostChooserModal />
    </>
  );
}

function allowHostOne(host: HostProfile): boolean {
  return host.serverId === HOST_ONE.serverId;
}

beforeEach(() => {
  mocks.reset();
});

afterEach(() => cleanup());

describe("HostChooser upstream AO70 Wave201", () => {
  it("reports the unavailable no-host state without mounting the chooser", () => {
    const onNoHosts = vi.fn();
    render(<HostChooserHarness onChooseHost={vi.fn()} onNoHosts={onNoHosts} />);

    fireEvent.click(screen.getByTestId("open-host-chooser"));

    expect(onNoHosts).toHaveBeenCalledTimes(1);
    expect(mocks.addHost).not.toHaveBeenCalled();
    expect(screen.queryByTestId("host-chooser")).toBeNull();
  });

  it("falls back to add-host when no hosts are available and no callback is supplied", () => {
    render(<HostChooserHarness onChooseHost={vi.fn()} />);

    fireEvent.click(screen.getByTestId("open-host-chooser"));

    expect(mocks.addHost).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("host-chooser")).toBeNull();
  });

  it("auto-selects the only available host without opening a modal", () => {
    mocks.setHosts([HOST_ONE]);
    const onChooseHost = vi.fn();
    render(<HostChooserHarness filter={allowHostOne} onChooseHost={onChooseHost} />);

    fireEvent.click(screen.getByTestId("open-host-chooser"));

    expect(onChooseHost).toHaveBeenCalledWith(HOST_ONE.serverId);
    expect(screen.queryByTestId("host-chooser")).toBeNull();
  });

  it("shows no matches, recovers when the query is cleared, and selects a host", () => {
    mocks.setHosts([HOST_ONE, HOST_TWO]);
    const onChooseHost = vi.fn();
    render(
      <HostChooserHarness onChooseHost={onChooseHost} onDismiss={vi.fn()} requireExplicitChoice />,
    );

    fireEvent.click(screen.getByTestId("open-host-chooser"));
    expect(screen.getByTestId("host-chooser-row-synthetic-host-one")).not.toBeNull();
    expect(screen.getByTestId("host-chooser-row-synthetic-host-two")).not.toBeNull();

    fireEvent.change(screen.getByTestId("host-chooser-search"), {
      target: { value: "does-not-exist" },
    });
    expect(screen.getByText("No matching hosts")).not.toBeNull();

    fireEvent.change(screen.getByTestId("host-chooser-search"), {
      target: { value: "synthetic-host-two" },
    });
    expect(screen.getByTestId("host-chooser-row-synthetic-host-two")).not.toBeNull();
    expect(screen.queryByTestId("host-chooser-row-synthetic-host-one")).toBeNull();

    fireEvent.click(screen.getByTestId("host-chooser-row-synthetic-host-two"));
    expect(onChooseHost).toHaveBeenCalledWith(HOST_TWO.serverId);
    expect(screen.queryByTestId("host-chooser")).toBeNull();
  });
});
