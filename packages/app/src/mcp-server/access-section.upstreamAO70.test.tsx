/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonPermission, McpServerStatus } from "@getpaseo/protocol/messages";
import {
  createMcpServerModel,
  type McpServerAccess,
  type McpServerClient,
  type McpServerConfigPatch,
  type McpServerModel,
} from "./model";
import { fakeCredential, fakeStatus } from "./test-fixtures";
import { AccessSection } from "./access-section";

interface Call {
  kind: "configure" | "revoke";
  patch?: McpServerConfigPatch;
  credentialId?: string;
}

interface SettingsRowProps {
  children?: React.ReactNode;
  error?: string;
  hint?: React.ReactNode;
  label?: string;
  testID?: string;
}

interface SettingsSwitchProps extends SettingsRowProps {
  disabled?: boolean;
  onValueChange?: (value: boolean) => void;
  value: boolean | null;
}

interface SettingsSelectProps extends SettingsRowProps {
  disabled?: boolean;
  onValueChange: (value: string) => void;
  options: readonly { label: string; value: string }[];
  value: string;
}

const mocks = vi.hoisted(() => {
  let confirmResult = false;
  const t = (key: string, options?: Record<string, string | number>) => {
    const translations: Record<string, string> = {
      "mcpServer.auth.section": "Access",
      "mcpServer.auth.bearerTokens": "Bearer tokens",
      "mcpServer.auth.bearerTokensHint": "Require a token to connect.",
      "mcpServer.auth.oauth": "Sign in",
      "mcpServer.auth.oauthHint": "Require sign-in to connect.",
      "mcpServer.auth.defaultAccess": "Default access",
      "mcpServer.auth.defaultAccessNone": "None (no tools)",
      "mcpServer.auth.defaultAccessNoneHint": "No tools",
      "mcpServer.auth.defaultAccessCustom": "Custom",
      "mcpServer.auth.noAuthTitle": "No authentication",
      "mcpServer.auth.noAuthDescription": "Every client gets the default access below.",
      "mcpServer.presets.read": "Read-only",
      "mcpServer.presets.readHint": "Read-only access",
      "mcpServer.presets.orchestrate": "Orchestrate",
      "mcpServer.presets.orchestrateHint": "Orchestrate access",
      "mcpServer.presets.full": "Full access",
      "mcpServer.presets.fullHint": "Full access",
      "mcpServer.access.neverUsed": "Never used",
      "mcpServer.access.revoke": "Revoke",
      "mcpServer.access.revokeTitle": "Revoke access",
      "mcpServer.access.revokeMessage": "Revoke access for {{label}}?",
      "mcpServer.access.revokeFailed": `Revoke failed: ${String(options?.message)}`,
      "mcpServer.access.empty": "No tokens or sign-ins yet.",
      "mcpServer.server.saveFailed": `Save failed: ${String(options?.message)}`,
      "common.actions.cancel": "Cancel",
    };
    return translations[key] ?? key;
  };

  return {
    getConfirmResult: () => confirmResult,
    reset() {
      confirmResult = false;
    },
    setConfirmResult(value: boolean) {
      confirmResult = value;
    },
    t,
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mocks.t }),
}));

vi.mock("react-native", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: { colors: Record<string, string> }) => object) =>
      factory({ colors: new Proxy({}, { get: () => "#000" }) }),
  },
}));

vi.mock("@/components/settings", () => ({
  SettingsAction: ({
    actionLabel,
    onPress,
    testID,
  }: {
    actionLabel: string;
    onPress: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {actionLabel}
    </button>
  ),
  SettingsCard: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  SettingsRow: ({ children, error, hint, label, testID }: SettingsRowProps) => (
    <div data-testid={testID}>
      <span>{label}</span>
      <span>{hint}</span>
      {error ? <span data-testid={`${testID}-error`}>{error}</span> : null}
      {children}
    </div>
  ),
  SettingsSection: ({ children, title }: { children?: React.ReactNode; title: string }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
  SettingsSelect: function MockSettingsSelect({
    disabled,
    error,
    hint,
    label,
    onValueChange,
    options,
    testID,
    value,
  }: SettingsSelectProps) {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLSelectElement>) => onValueChange(event.currentTarget.value),
      [onValueChange],
    );
    return (
      <div data-testid={`${testID}-row`}>
        <span>{label}</span>
        <span>{hint}</span>
        {error ? <span data-testid={`${testID}-error`}>{error}</span> : null}
        <select data-testid={testID} disabled={disabled} value={value} onChange={handleChange}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
    );
  },
  SettingsSwitch: function MockSettingsSwitch({
    disabled,
    error,
    hint,
    label,
    onValueChange,
    testID,
    value,
  }: SettingsSwitchProps) {
    const handleClick = React.useCallback(() => {
      if (!disabled && value !== null) onValueChange?.(!value);
    }, [disabled, onValueChange, value]);
    return (
      <div data-testid={`${testID}-row`}>
        <span>{label}</span>
        <span>{hint}</span>
        {error ? <span data-testid={`${testID}-error`}>{error}</span> : null}
        <button
          type="button"
          role="switch"
          aria-checked={value === true}
          aria-disabled={disabled}
          data-testid={testID}
          disabled={disabled}
          onClick={handleClick}
        >
          {value ? "On" : "Off"}
        </button>
      </div>
    );
  },
}));

vi.mock("@/components/ui/alert", () => ({
  Alert: ({
    children,
    description,
    title,
    testID,
  }: {
    children?: React.ReactNode;
    description?: string;
    title?: string;
    testID?: string;
  }) => (
    <div data-testid={testID} role="alert">
      {title}
      {description}
      {children}
    </div>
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
vi.mock("@/components/ui/dropdown-menu", () => ({ DropdownMenuItem: () => null }));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => null }));
vi.mock("@/utils/confirm-dialog", () => ({
  confirmDialog: async () => mocks.getConfirmResult(),
}));
vi.mock("./grant-sheets", () => ({
  ApprovalCodeSheet: () => null,
  TokenSheet: () => null,
}));

function recordingModel(): { calls: Call[]; model: McpServerModel; stop: () => void } {
  const calls: Call[] = [];
  let failNextRevoke = true;
  const observation = () => ({
    subscribe: () => () => {},
    release: async () => {},
  });
  const client: McpServerClient = {
    getLastServerInfoMessage: () => ({ features: { mcpServer: true, mcpServerOAuth: true } }),
    observeMcpServerStatus: observation,
    observeMcpServerAccess: observation,
    configureMcpServer: async (patch) => {
      calls.push({ kind: "configure", patch });
      return fakeStatus();
    },
    listTunnelProviders: async () => ({ providers: [] }),
    createMcpServerToken: async (input: { label: string; permissions: DaemonPermission[] }) => ({
      credential: fakeCredential({ label: input.label }),
      token: "synthetic-token",
    }),
    revokeMcpServerCredential: async (credentialId) => {
      calls.push({ kind: "revoke", credentialId });
      if (failNextRevoke) {
        failNextRevoke = false;
        throw new Error("Synthetic revoke failure");
      }
      return true;
    },
    decideMcpServerApproval: async () => {},
    createMcpServerApprovalCode: async () => ({
      code: "SYNTHETIC-CODE",
      expiresAt: "2026-01-01T00:10:00.000Z",
    }),
  };
  const model = createMcpServerModel({ getClient: () => client, subscribe: () => () => {} });
  const stop = model.subscribe(() => {});
  return { calls, model, stop };
}

const LISTED_ACCESS: { kind: "ready"; value: McpServerAccess } = {
  kind: "ready",
  value: {
    credentials: [
      fakeCredential({
        id: "synthetic-credential",
        label: "Synthetic client",
        permissions: ["daemon.read", "workspace.read"],
      }),
    ],
    approvals: [],
  },
};

function mountAccess(
  model: McpServerModel,
  status: McpServerStatus,
  access: typeof LISTED_ACCESS = LISTED_ACCESS,
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AccessSection model={model} status={status} signInSupported access={access} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.reset();
});

afterEach(() => {
  cleanup();
});

describe("AccessSection upstream AO70", () => {
  it("shows visible credential access, rejects revoke confirmation, then exposes failure and retry", async () => {
    const { calls, model, stop } = recordingModel();
    mountAccess(model, fakeStatus());

    expect(screen.getByTestId("mcp-server-credential-synthetic-credential").textContent).toContain(
      "Read-only · Never used",
    );
    expect(screen.getByTestId("mcp-server-revoke-synthetic-credential").textContent).toBe("Revoke");

    fireEvent.click(screen.getByTestId("mcp-server-revoke-synthetic-credential"));
    await Promise.resolve();
    expect(calls).toEqual([]);

    mocks.setConfirmResult(true);
    fireEvent.click(screen.getByTestId("mcp-server-revoke-synthetic-credential"));
    await waitFor(() => {
      expect(
        screen.getByTestId("mcp-server-credential-synthetic-credential-error").textContent,
      ).toBe("Revoke failed: Synthetic revoke failure");
    });
    expect(calls).toEqual([{ kind: "revoke", credentialId: "synthetic-credential" }]);

    fireEvent.click(screen.getByTestId("mcp-server-revoke-synthetic-credential"));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toEqual({ kind: "revoke", credentialId: "synthetic-credential" });
    stop();
  });

  it("changes default permissions through the visible selector", async () => {
    const { calls, model, stop } = recordingModel();
    const status = fakeStatus({
      auth: { bearerTokens: false, oauth: false, defaultPermissions: [] },
    });
    const rendered = mountAccess(model, status);

    expect(screen.getByTestId("mcp-server-no-auth-warning").textContent).toContain(
      "Every client gets the default access below.",
    );
    expect((screen.getByTestId("mcp-server-default-access") as HTMLSelectElement).value).toBe(
      "none",
    );

    fireEvent.change(screen.getByTestId("mcp-server-default-access"), {
      target: { value: "read" },
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      kind: "configure",
      patch: { auth: { defaultPermissions: ["daemon.read", "workspace.read"] } },
    });

    const updatedStatus = fakeStatus({
      auth: {
        bearerTokens: false,
        oauth: false,
        defaultPermissions: ["daemon.read", "workspace.read"],
      },
    });
    rendered.rerender(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AccessSection
          model={model}
          status={updatedStatus}
          signInSupported
          access={LISTED_ACCESS}
        />
      </QueryClientProvider>,
    );
    expect((screen.getByTestId("mcp-server-default-access") as HTMLSelectElement).value).toBe(
      "read",
    );
    stop();
  });
});
