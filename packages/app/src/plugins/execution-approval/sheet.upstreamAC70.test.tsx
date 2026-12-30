/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pluginExecutionApprovals } from "./index";
import { PluginExecutionApprovalSheet } from "./sheet";

vi.mock("@react-native-async-storage/async-storage", () => {
  const values = new Map<string, string>();
  return {
    default: {
      getItem: async (key: string) => values.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: async (key: string) => {
        values.delete(key);
      },
    },
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { step?: number; total?: number }) => {
      const messages: Record<string, string> = {
        "settings.plugins.clientExecution.promptTitle": "Plugin execution approval",
        "settings.plugins.clientExecution.promptDescription":
          "Allow this plugin to execute on this host?",
        "settings.plugins.clientExecution.pluginLabel": "Plugin",
        "settings.plugins.clientExecution.hostLabel": "Host",
        "settings.plugins.clientExecution.decline": "Deny",
        "settings.plugins.clientExecution.allow": "Allow",
      };
      if (key === "settings.plugins.clientExecution.queueProgress") {
        return `${values?.step} of ${values?.total}`;
      }
      return messages[key] ?? key;
    },
  }),
}));

vi.mock("react-native", async () => {
  const ReactModule = await vi.importActual<typeof import("react")>("react");
  const Text = ({ children, testID }: { children?: ReactNode; testID?: string }) =>
    ReactModule.createElement("span", { "data-testid": testID }, children);
  const View = ({ children, testID }: { children?: ReactNode; testID?: string }) =>
    ReactModule.createElement("div", { "data-testid": testID }, children);
  return { Text, View };
});

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: unknown) => unknown) =>
      factory({
        colors: { foregroundMuted: "#667085" },
        fontSize: { sm: 12, base: 14 },
        spacing: { 1: 4, 2: 8, 4: 16 },
      }),
  },
}));

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    header,
    onClose,
    testID,
    visible,
  }: {
    children?: ReactNode;
    header?: { title?: string; actions?: ReactNode };
    onClose?: () => void;
    testID?: string;
    visible: boolean;
  }) =>
    visible ? (
      <section data-testid={testID}>
        <h1>{header?.title}</h1>
        {header?.actions}
        {children}
        <button type="button" data-testid="plugin-execution-approval-close" onClick={onClose}>
          Close
        </button>
      </section>
    ) : null,
}));

vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SettingsRow: ({ hint, label }: { hint?: ReactNode; label?: string }) => (
    <div>
      <span>{label}</span>
      {hint}
    </div>
  ),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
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

vi.mock("@/plugins/plugin-list", () => ({
  usePluginDisplayName: () => "Friendly Plugin",
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "host-sheet", label: "Laptop" }],
}));

const HOST_ID = "host-sheet";
const FIRST_PLUGIN = "plugin-first";
const SECOND_PLUGIN = "plugin-second";

beforeEach(async () => {
  await pluginExecutionApprovals.load();
  pluginExecutionApprovals.dismissQueue();
  pluginExecutionApprovals.clearHost(HOST_ID);
  await pluginExecutionApprovals.flushPersistence();
});

afterEach(() => {
  cleanup();
});

describe("PluginExecutionApprovalSheet upstream AC70", () => {
  it("shows the active request and advances through visible allow and deny actions", async () => {
    await act(async () => {
      pluginExecutionApprovals.reconcileHostPlugins(HOST_ID, [FIRST_PLUGIN, SECOND_PLUGIN]);
      await Promise.resolve();
    });
    render(<PluginExecutionApprovalSheet />);

    expect(screen.getByTestId("plugin-execution-approval")).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Plugin execution approval" })).not.toBeNull();
    expect(screen.getByText("Allow this plugin to execute on this host?")).not.toBeNull();
    expect(screen.getByTestId("plugin-execution-approval-plugin").textContent).toBe(
      "Friendly Plugin (plugin-first)",
    );
    expect(screen.getByTestId("plugin-execution-approval-host").textContent).toBe(
      "Laptop (host-sheet)",
    );
    expect(screen.getByTestId("plugin-execution-approval-progress").textContent).toBe("1 of 2");

    fireEvent.click(screen.getByTestId("plugin-execution-approval-allow"));

    await waitFor(() => {
      expect(screen.getByTestId("plugin-execution-approval-plugin").textContent).toBe(
        "Friendly Plugin (plugin-second)",
      );
    });
    expect(pluginExecutionApprovals.getDecision(HOST_ID, FIRST_PLUGIN)).toBe("approved");
    expect(screen.getByTestId("plugin-execution-approval-progress").textContent).toBe("2 of 2");

    fireEvent.click(screen.getByTestId("plugin-execution-approval-decline"));

    await waitFor(() => {
      expect(screen.queryByTestId("plugin-execution-approval")).toBeNull();
    });
    expect(pluginExecutionApprovals.getDecision(HOST_ID, SECOND_PLUGIN)).toBe("declined");
    expect(pluginExecutionApprovals.getQueueState()).toEqual({
      current: null,
      pendingCount: 0,
      step: 0,
      totalInBatch: 0,
    });
  });

  it("dismisses visible pending requests, then requeues after clearHost for a retry", async () => {
    await act(async () => {
      pluginExecutionApprovals.reconcileHostPlugins(HOST_ID, [FIRST_PLUGIN, SECOND_PLUGIN]);
      await Promise.resolve();
    });
    render(<PluginExecutionApprovalSheet />);

    fireEvent.click(screen.getByTestId("plugin-execution-approval-close"));

    await waitFor(() => {
      expect(screen.queryByTestId("plugin-execution-approval")).toBeNull();
    });
    expect(pluginExecutionApprovals.getDecision(HOST_ID, FIRST_PLUGIN)).toBe("declined");
    expect(pluginExecutionApprovals.getDecision(HOST_ID, SECOND_PLUGIN)).toBe("declined");

    await act(async () => {
      pluginExecutionApprovals.clearHost(HOST_ID);
      pluginExecutionApprovals.reconcileHostPlugins(HOST_ID, [FIRST_PLUGIN]);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByTestId("plugin-execution-approval")).not.toBeNull();
      expect(screen.getByTestId("plugin-execution-approval-plugin").textContent).toBe(
        "Friendly Plugin (plugin-first)",
      );
    });
    expect(pluginExecutionApprovals.getDecision(HOST_ID, FIRST_PLUGIN)).toBeNull();

    fireEvent.click(screen.getByTestId("plugin-execution-approval-allow"));
    await waitFor(() => {
      expect(screen.queryByTestId("plugin-execution-approval")).toBeNull();
    });
    expect(pluginExecutionApprovals.getDecision(HOST_ID, FIRST_PLUGIN)).toBe("approved");
  });
});
