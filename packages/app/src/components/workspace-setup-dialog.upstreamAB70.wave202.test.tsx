/** @vitest-environment jsdom */

import React, { useCallback, useState, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SERVER_ID = "server-wave202";
const SOURCE_DIRECTORY = "/workspaces/paseo";

type WorkspaceCreateResponse = Awaited<ReturnType<DaemonClient["createWorkspace"]>>;
type CreateWorkspaceInput = Parameters<DaemonClient["createWorkspace"]>[0];
interface PendingSetup {
  serverId: string;
  sourceDirectory: string;
  displayName: string;
  creationMethod: "open_project" | "create_worktree";
  creationId: string;
  worktreeSlug: string;
}

interface SetupStoreState {
  pendingWorkspaceSetup: PendingSetup | null;
  clearWorkspaceSetup: () => void;
}

const env = vi.hoisted(() => {
  const state: SetupStoreState = {
    pendingWorkspaceSetup: null,
    clearWorkspaceSetup: () => {
      state.pendingWorkspaceSetup = null;
    },
  };
  return {
    connected: true,
    setupState: state,
    client: {
      createWorkspace: vi.fn<DaemonClient["createWorkspace"]>(),
    },
    acceptWorkspaceSnapshots: vi.fn(),
    acceptAgentSnapshot: vi.fn(),
    setHasHydratedWorkspaces: vi.fn(),
    navigateToAgent: vi.fn(),
    navigateToWorkspace: vi.fn(),
    toastError: vi.fn(),
  };
});

const workspace: NonNullable<WorkspaceCreateResponse["workspace"]> = {
  id: "workspace-wave202",
  projectId: null,
  projectDisplayName: "Paseo",
  projectRootPath: SOURCE_DIRECTORY,
  workspaceDirectory: SOURCE_DIRECTORY,
  workspaceKind: "directory",
  projectKind: "git",
  name: "Paseo",
  status: "done",
  statusEnteredAt: null,
  archivingAt: null,
  activityAt: null,
  diffStat: null,
  scripts: [],
};

const createdAgent: AgentSnapshotPayload = {
  id: "agent-wave202",
  provider: "codex",
  cwd: SOURCE_DIRECTORY,
  model: "gpt-5",
  createdAt: "2026-12-30T00:00:00.000Z",
  updatedAt: "2026-12-30T00:00:00.000Z",
  lastUserMessageAt: "2026-12-30T00:00:00.000Z",
  status: "idle",
  capabilities: {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: false,
    supportsToolInvocations: true,
  },
  currentModeId: null,
  availableModes: [],
  pendingPermissions: [],
  persistence: null,
  title: null,
  labels: {},
};

function pendingSetup(): PendingSetup {
  return {
    serverId: SERVER_ID,
    sourceDirectory: SOURCE_DIRECTORY,
    displayName: "Paseo",
    creationMethod: "open_project",
    creationId: "creation-wave202",
    worktreeSlug: "paseo-wave202",
  };
}

function createWorkspaceResponse(
  overrides: Partial<WorkspaceCreateResponse> = {},
): WorkspaceCreateResponse {
  return {
    requestId: "request-wave202",
    setupTerminalId: null,
    error: null,
    workspace,
    agent: createdAgent,
    ...overrides,
  };
}

vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: <T,>(values: { web?: T; default?: T }) => values.web ?? values.default,
  },
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: Record<string, unknown>) => Record<string, unknown>) =>
      factory({
        spacing: { 2: 8, 3: 12, 4: 16, 6: 24 },
        fontSize: { base: 16 },
        colors: { foregroundMuted: "#666", surface2: "#eee" },
      }),
  },
}));

vi.mock("@/keyboard/shift", () => ({
  KeyboardTranslateView: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("@/components/file-drop/file-drop-zone", () => ({
  FileDropZone: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("@/components/project-icon-view", () => ({
  ProjectIconView: ({ initial }: { initial: string }) => (
    <span aria-label="Project icon">{initial}</span>
  ),
}));

vi.mock("@/projects/icons", () => ({
  useProjectIcon: () => ({ icon: null }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: env.toastError }),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (serverId: string) =>
    serverId === SERVER_ID && env.connected ? env.client : null,
  useHostRuntimeIsConnected: (serverId: string) => serverId === SERVER_ID && env.connected,
  getHostRuntimeStore: () => ({
    acceptWorkspaceSnapshots: env.acceptWorkspaceSnapshots,
    acceptAgentSnapshot: env.acceptAgentSnapshot,
  }),
}));

vi.mock("@/stores/session-store", () => {
  const sessionState = {
    sessions: {},
    setHasHydratedWorkspaces: env.setHasHydratedWorkspaces,
  };
  const useSessionStore = <T,>(selector: (state: typeof sessionState) => T): T =>
    selector(sessionState);
  return {
    useSessionStore,
    normalizeWorkspaceDescriptor: (value: WorkspaceCreateResponse["workspace"]) => value,
  };
});

vi.mock("@/stores/workspace-setup-store", () => {
  const useWorkspaceSetupStore = <T,>(selector: (state: SetupStoreState) => T): T =>
    selector(env.setupState);
  useWorkspaceSetupStore.getState = () => env.setupState;
  return { useWorkspaceSetupStore };
});

vi.mock("@/utils/navigate-to-agent", () => ({
  navigateToAgent: env.navigateToAgent,
}));

vi.mock("@/stores/navigation-active-workspace-store", () => ({
  navigateToWorkspace: env.navigateToWorkspace,
}));

vi.mock("@/workspace/legacy-daemon-workspaces", () => ({
  applyLegacyDaemonWorkspaceOwnership: ({ agent: snapshot }: { agent: AgentSnapshotPayload }) =>
    snapshot,
}));

vi.mock("@/utils/agent-snapshots", () => ({
  normalizeAgentSnapshot: (value: AgentSnapshotPayload) => value,
}));

vi.mock("@/utils/error-messages", () => ({
  toErrorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}));

vi.mock("@/composer/draft/creation-key", () => ({
  draftCreationKey: (creationId: string) => `${creationId}:stable-key`,
}));

vi.mock("@/attachments/service", () => ({
  prepareImageAttachmentsForSend: vi.fn(async () => ({})),
}));

vi.mock("@/composer/attachments/submit", () => ({
  resolveComposerAttachmentSubmitFormat: () => "metadata",
  splitComposerAttachmentsForSubmit: (attachments: unknown[]) => ({
    attachments,
    images: [],
  }),
}));

vi.mock("@/composer/draft/input-draft", () => ({
  useAgentInputDraft: () => ({
    textSource: { getSnapshot: () => "" },
    editText: () => undefined,
    textReplacement: { kind: "initial", key: "wave202", text: "" },
    attachments: [],
    setAttachments: () => undefined,
    getRevision: () => 0,
    clear: () => undefined,
    composerState: {
      selectedProvider: "codex",
      effectiveModeId: "default",
      effectiveModelId: "gpt-5",
      effectiveThinkingOptionId: "standard",
      selectedSystemPrompt: "",
      agentControls: {},
      commandDraft: undefined,
    },
  }),
}));

interface ComposerProps {
  onSubmitMessage: (payload: {
    text: string;
    attachments: [];
    cwd: string;
  }) => void | Promise<void>;
  isSubmitLoading: boolean;
  cwd: string;
  error: string | null;
}

function TestComposer({ onSubmitMessage, isSubmitLoading, cwd, error }: ComposerProps) {
  const [text, setText] = useState("");
  const handleTextChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    setText(event.currentTarget.value);
  }, []);
  const handleSubmit = useCallback(() => {
    void onSubmitMessage({ text, attachments: [], cwd });
  }, [cwd, onSubmitMessage, text]);
  return (
    <div>
      <label>
        Initial prompt
        <input value={text} onChange={handleTextChange} />
      </label>
      <button type="button" disabled={isSubmitLoading} onClick={handleSubmit}>
        Create workspace
      </button>
      {error ? <div role="alert">{error}</div> : null}
    </div>
  );
}

vi.mock("@/composer", () => ({ Composer: TestComposer }));

vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    visible,
    header,
    onClose,
    children,
  }: {
    visible: boolean;
    header: { title: string; subtitle?: ReactNode };
    onClose: () => void;
    children: ReactNode;
  }) =>
    visible ? (
      <section role="dialog" aria-label={header.title}>
        {header.subtitle}
        <button type="button" onClick={onClose}>
          Cancel setup
        </button>
        {children}
      </section>
    ) : null,
}));

import { WorkspaceSetupDialog } from "./workspace-setup-dialog";

function mountDialog() {
  env.setupState.pendingWorkspaceSetup = pendingSetup();
  return render(<WorkspaceSetupDialog />);
}

beforeEach(() => {
  env.connected = true;
  env.setupState.pendingWorkspaceSetup = pendingSetup();
  env.client.createWorkspace.mockReset().mockResolvedValue(createWorkspaceResponse());
  env.acceptWorkspaceSnapshots.mockReset();
  env.acceptAgentSnapshot.mockReset();
  env.setHasHydratedWorkspaces.mockReset();
  env.navigateToAgent.mockReset();
  env.navigateToWorkspace.mockReset();
  env.toastError.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("WorkspaceSetupDialog upstream AB70 Wave202", () => {
  it("mounts the visible setup surface and cancels without creating a workspace", () => {
    mountDialog();

    expect(screen.getByRole("dialog", { name: "workspaceSetup.title" }).getAttribute("role")).toBe(
      "dialog",
    );
    expect(screen.getByRole("textbox", { name: "Initial prompt" }).tagName).toBe("INPUT");
    expect(screen.getByRole("button", { name: "Create workspace" }).hasAttribute("disabled")).toBe(
      false,
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel setup" }));

    expect(env.setupState.pendingWorkspaceSetup).toBeNull();
    expect(env.client.createWorkspace).not.toHaveBeenCalled();
  });

  it("submits the prompt through the connected client and navigates to the created agent", async () => {
    mountDialog();
    fireEvent.change(screen.getByRole("textbox", { name: "Initial prompt" }), {
      target: { value: "Inspect the workspace" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

    await waitFor(() => expect(env.navigateToAgent).toHaveBeenCalledTimes(1));
    const request = env.client.createWorkspace.mock.calls[0]?.[0] as
      | CreateWorkspaceInput
      | undefined;
    expect(request).toMatchObject({
      source: { kind: "directory", path: SOURCE_DIRECTORY },
      agent: {
        provider: "codex",
        cwd: SOURCE_DIRECTORY,
        initialPrompt: "Inspect the workspace",
      },
      idempotencyKey: "creation-wave202:stable-key",
    });
    expect(env.acceptWorkspaceSnapshots).toHaveBeenCalledTimes(1);
    expect(env.acceptAgentSnapshot).toHaveBeenCalledTimes(1);
    expect(env.navigateToAgent).toHaveBeenCalledWith({
      serverId: SERVER_ID,
      agentId: "agent-wave202",
    });
    expect(env.setupState.pendingWorkspaceSetup).toBeNull();
  });

  it("keeps a creation failure visible and lets the user retry successfully", async () => {
    mountDialog();
    env.client.createWorkspace
      .mockRejectedValueOnce(new Error("workspace-open-failed"))
      .mockResolvedValueOnce(createWorkspaceResponse());

    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

    expect((await screen.findByRole("alert")).textContent).toBe("workspace-open-failed");
    expect(screen.getByRole("button", { name: "Create workspace" }).hasAttribute("disabled")).toBe(
      false,
    );
    expect(env.setupState.pendingWorkspaceSetup).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

    await waitFor(() => expect(env.navigateToAgent).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(env.client.createWorkspace).toHaveBeenCalledTimes(2);
    expect(env.setupState.pendingWorkspaceSetup).toBeNull();
  });

  it("shows a disconnected-host error, then recovers after the connection returns", async () => {
    env.connected = false;
    const view = mountDialog();

    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "workspaceSetup.errors.hostDisconnected",
    );
    expect(env.client.createWorkspace).not.toHaveBeenCalled();

    env.connected = true;
    view.rerender(<WorkspaceSetupDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));

    await waitFor(() => expect(env.navigateToAgent).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(env.client.createWorkspace).toHaveBeenCalledTimes(1);
    expect(env.setupState.pendingWorkspaceSetup).toBeNull();
  });
});
