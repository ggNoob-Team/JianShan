/**
 * @vitest-environment jsdom
 */

/* oxlint-disable react-perf/jsx-no-new-object-as-prop, react-perf/jsx-no-new-function-as-prop -- test fixtures */

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDeviceSummary } from "@getpaseo/protocol/hosts";

const mocks = vi.hoisted(() => ({
  clientRole: "admin" as "admin" | "member",
  features: { hostDeviceList: true, hostDeviceRemarks: true },
  devices: [] as HostDeviceSummary[],
  setHostDeviceRemark: vi.fn(async (_registrationId: string, _remark: string | null) => undefined),
  refetch: vi.fn(async () => undefined),
  nextRemark: "",
  modalProps: null as {
    allowEmpty?: boolean;
    initialValue: string;
    maxLength?: number;
  } | null,
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "srv_remote" }],
  useHostRuntimeClient: () => ({
    setHostDeviceRemark: mocks.setHostDeviceRemark,
  }),
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeSnapshot: () => ({ clientGeneration: 1 }),
}));

vi.mock("@/runtime/use-host-client-identity", () => ({
  useHostClientIdentity: () => ({
    clientName: "Alice",
    clientRole: mocks.clientRole,
    authoritative: true,
  }),
}));

vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({
      sessions: { srv_remote: { serverInfo: { features: mocks.features } } },
    }),
}));

vi.mock("@/data/query", () => ({
  useFetchQuery: () => ({
    data: mocks.devices,
    isLoading: false,
    error: null,
    refetch: mocks.refetch,
  }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => {
      if (key === "settings.host.devices.remarkValue") return `Note: ${values?.remark ?? ""}`;
      return key;
    },
  }),
}));

vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ title, children }: { title: string; children?: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));

vi.mock("@/components/ui/alert", () => ({
  Alert: ({ title, description }: { title?: string; description?: string }) => (
    <div role="alert">
      {title}
      {description}
    </div>
  ),
}));

vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => null,
}));

vi.mock("@/components/ui/status-badge", () => ({
  StatusBadge: ({ label }: { label: string }) => <span>{label}</span>,
}));

vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({
    children,
    onPress,
    accessibilityLabel,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
    testID?: string;
  }) => (
    <button type="button" onClick={onPress} aria-label={accessibilityLabel} data-testid={testID}>
      {children}
    </button>
  ),
}));

vi.mock("@/components/rename-modal", async () => {
  const ReactModule = await import("react");
  return {
    AdaptiveRenameModal: (props: {
      visible: boolean;
      initialValue: string;
      allowEmpty?: boolean;
      maxLength?: number;
      onSubmit: (value: string) => Promise<void> | void;
      onClose: () => void;
      testID?: string;
    }) => {
      const [error, setError] = ReactModule.useState<string | null>(null);
      const [value, setValue] = ReactModule.useState(props.initialValue);
      ReactModule.useEffect(() => {
        if (!props.visible) return;
        setValue(props.initialValue);
        setError(null);
      }, [props.initialValue, props.visible, setError, setValue]);
      mocks.modalProps = {
        allowEmpty: props.allowEmpty,
        initialValue: props.initialValue,
        maxLength: props.maxLength,
      };
      if (!props.visible) return null;
      const submit = () => {
        void Promise.resolve(props.onSubmit(value)).then(
          () => props.onClose(),
          (cause) => setError(cause instanceof Error ? cause.message : String(cause)),
        );
      };
      return (
        <div role="dialog" data-testid={props.testID}>
          <input
            data-testid={`${props.testID}-input`}
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              mocks.nextRemark = event.target.value;
            }}
          />
          <button type="button" data-testid={`${props.testID}-submit`} onClick={submit}>
            save
          </button>
          {error ? <div role="alert">{error}</div> : null}
        </div>
      );
    },
  };
});

import { HostDevicesPage } from "./host-devices-page";

function device(overrides: Partial<HostDeviceSummary> = {}): HostDeviceSummary {
  return {
    registrationId: "hst_device",
    serverId: "srv_device",
    sourceKey: "srv_device",
    name: "Office Mac",
    status: "online",
    activityKnown: true,
    activeAgentCount: 0,
    activeControlSessionCount: 0,
    lastOnlineAt: null,
    error: null,
    remark: "Design Mac",
    ...overrides,
  };
}

describe("HostDevicesPage", () => {
  beforeEach(() => {
    mocks.clientRole = "admin";
    mocks.features = { hostDeviceList: true, hostDeviceRemarks: true };
    mocks.devices = [device()];
    mocks.nextRemark = "";
    mocks.modalProps = null;
    mocks.setHostDeviceRemark.mockReset();
    mocks.setHostDeviceRemark.mockResolvedValue(undefined);
    mocks.refetch.mockReset();
    mocks.refetch.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows remarks to members without exposing edit controls", () => {
    mocks.clientRole = "member";
    render(<HostDevicesPage serverId="srv_remote" />);

    expect(screen.getByTestId("host-device-remark-hst_device").textContent).toContain("Design Mac");
    expect(screen.queryByTestId("host-device-remark-edit-hst_device")).toBeNull();
  });

  it("hides edit controls when the host does not support device remarks", () => {
    mocks.features = { hostDeviceList: true, hostDeviceRemarks: false };
    render(<HostDevicesPage serverId="srv_remote" />);

    expect(screen.queryByTestId("host-device-remark-edit-hst_device")).toBeNull();
  });

  it("lets an admin edit and clear a device remark", async () => {
    render(<HostDevicesPage serverId="srv_remote" />);

    fireEvent.click(screen.getByTestId("host-device-remark-edit-hst_device"));
    expect(mocks.modalProps).toEqual({
      allowEmpty: true,
      initialValue: "Design Mac",
      maxLength: 256,
    });

    fireEvent.change(screen.getByTestId("host-device-remark-modal-input"), {
      target: { value: "  Build Mac  " },
    });
    fireEvent.click(screen.getByTestId("host-device-remark-modal-submit"));
    await waitFor(() =>
      expect(mocks.setHostDeviceRemark).toHaveBeenCalledWith("hst_device", "Build Mac"),
    );
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("host-device-remark-modal")).toBeNull();

    fireEvent.click(screen.getByTestId("host-device-remark-edit-hst_device"));
    fireEvent.change(screen.getByTestId("host-device-remark-modal-input"), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByTestId("host-device-remark-modal-submit"));
    await waitFor(() => expect(mocks.setHostDeviceRemark).toHaveBeenCalledWith("hst_device", null));
  });

  it("keeps the editor open with an error when saving the remark fails", async () => {
    mocks.setHostDeviceRemark.mockRejectedValueOnce(
      new Error("Only a host admin can edit device remarks"),
    );
    render(<HostDevicesPage serverId="srv_remote" />);

    fireEvent.click(screen.getByTestId("host-device-remark-edit-hst_device"));
    fireEvent.change(screen.getByTestId("host-device-remark-modal-input"), {
      target: { value: "Build Mac" },
    });
    fireEvent.click(screen.getByTestId("host-device-remark-modal-submit"));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Only a host admin can edit device remarks",
      ),
    );
    expect(screen.getByTestId("host-device-remark-modal")).toBeDefined();
    expect(mocks.refetch).not.toHaveBeenCalled();
  });
});
