/** @vitest-environment jsdom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import type { ArchifyArtifactSummary } from "@getpaseo/protocol/messages";
import { archifyPanelRegistration } from "./archify-panel";

interface ArchifyWorkspaceData {
  artifacts: ArchifyArtifactSummary[];
}

const hostState = vi.hoisted(() => ({
  connected: true,
  supported: true,
  deleteSupported: true,
  client: null as {
    openArchifyWorkspace: (workspaceId: string) => Promise<ArchifyWorkspaceData>;
    readArchifyArtifact: (workspaceId: string, artifactId: string) => Promise<{ artifact: null }>;
    deleteArchifyArtifact: (workspaceId: string, artifactId: string) => Promise<{ error?: string }>;
  } | null,
}));
const queryState = vi.hoisted(() => ({
  data: { artifacts: [] as ArchifyArtifactSummary[] } as ArchifyWorkspaceData | undefined,
  refetch: vi.fn(async () => undefined),
}));

vi.mock("@/panels/pane-context", () => ({
  usePaneContext: () => ({
    workspace: { serverId: "server-1", workspaceId: "workspace-1" },
    target: { kind: "archify" },
    openAgentTab: vi.fn(),
  }),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => hostState.client,
  getHostRuntimeStore: () => ({
    getHosts: () => [],
    subscribeHostList: () => () => undefined,
    acquireDirectoryDemand: () => () => undefined,
  }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => hostState.supported }));
vi.mock("@/stores/session-store-hooks", () => ({ useWorkspaceFields: () => "/repo/workspace" }));
vi.mock("@/hooks/use-form-preferences", () => ({
  useFormPreferences: () => ({ preferences: {} }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [] }),
}));
vi.mock("@/data/query", () => ({
  useFetchQuery: () => ({
    data: queryState.data,
    isLoading: false,
    isError: false,
    refetch: queryState.refetch,
  }),
}));
vi.mock("@/file-panels/html-preview", () => ({ FileHtmlPreview: () => null }));
vi.mock("@/components/ui/text-input", () => ({ EditingTextInput: () => null }));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    disabled,
    onPress,
  }: {
    children?: React.ReactNode;
    disabled?: boolean;
    onPress?: () => void;
  }) => React.createElement("button", { type: "button", disabled, onClick: onPress }, children),
}));

void testI18n;

beforeEach(() => {
  hostState.connected = true;
  hostState.supported = true;
  hostState.deleteSupported = true;
  hostState.client = null;
  queryState.data = { artifacts: [] };
  queryState.refetch.mockReset();
  queryState.refetch.mockResolvedValue(undefined);
  vi.stubGlobal("React", React);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderPanel() {
  const Component = archifyPanelRegistration.component;
  return render(<Component />);
}

describe("Archify panel host and recovery states", () => {
  it("keeps an offline host failure visible and does not render generation controls", () => {
    renderPanel();

    expect(screen.getByText("Host is not connected")).not.toBeNull();
    expect(screen.queryByText("Generate")).toBeNull();
  });

  it("shows the host upgrade state when Archify generation is unsupported", () => {
    hostState.client = {
      openArchifyWorkspace: async () => ({ artifacts: [] }),
      readArchifyArtifact: async () => ({ artifact: null }),
      deleteArchifyArtifact: async () => ({}),
    };
    hostState.supported = false;

    renderPanel();

    expect(screen.getByText("Update this host to use Archify.")).not.toBeNull();
    expect(screen.queryByText("Generate")).toBeNull();
  });
});
