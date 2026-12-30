/** @vitest-environment jsdom */

import React, { useCallback, useState } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDraftTabSetup } from "@/workspace-tabs/model";
import type { WorkspaceRef } from "@/workspace/ref";
import { ComposerEditingSession } from "@/composer/editing-session";

const draftInputCall = vi.fn();
const createFlowCall = vi.fn();
const handleCreateFromInput = vi.fn();

function DraftComposerFixture({
  textSource,
  onSubmitMessage,
  cwd,
}: {
  textSource: { getSnapshot: () => string };
  onSubmitMessage: (payload: { text: string; attachments: []; cwd: string }) => void;
  cwd: string;
}) {
  const handleSubmit = useCallback(
    () => onSubmitMessage({ text: textSource.getSnapshot(), attachments: [], cwd }),
    [cwd, onSubmitMessage, textSource],
  );
  return (
    <div>
      <textarea aria-label="draft input" defaultValue={textSource.getSnapshot()} />
      <button type="button" onClick={handleSubmit}>
        submit draft
      </button>
      <output data-testid="draft-cwd">{cwd}</output>
    </div>
  );
}

vi.mock("@/composer", () => ({ Composer: DraftComposerFixture }));

vi.mock("@/composer/dock", () => ({
  ComposerDock: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/file-drop/file-drop-zone", () => ({
  FileDropZone: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/agent-stream/view", () => ({ AgentStreamView: () => null }));
vi.mock("@/composer/draft/import-pill", () => ({ ComposerImportPill: () => null }));
vi.mock("@/command-center/agent-control-registration", () => ({
  useAgentControlCommandCenterActions: () => undefined,
}));
vi.mock("@/hooks/use-settings", () => ({
  useSettings: (selector: (value: { openInSidePane: boolean }) => unknown) =>
    selector({ openInSidePane: false }),
}));
vi.mock("@/constants/layout", () => ({
  COMPACT_CONTENT_WIDTH: 600,
  COMPACT_FORM_FACTOR_WIDTH: 600,
  useIsCompactFormFactor: () => false,
}));
vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/hooks/use-container-width", () => ({
  useContainerWidthBelow: () => ({ onLayout: () => undefined, isBelow: false }),
}));
vi.mock("@/composer/editing-session", () => ({
  ComposerEditingSession: class {
    subscribe() {
      return () => undefined;
    }
    getFullscreen() {
      return false;
    }
  },
  useComposerEditingSession: () => ({
    subscribe: () => () => undefined,
    getFullscreen: () => false,
  }),
  useComposerFullscreen: () => false,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({ searchForge: async () => ({ items: [] }) }),
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useWorkspaceFields: () => ({ workspaceDirectory: "/workspace", id: "workspace-1" }),
}));
vi.mock("@/stores/create-flow-store", () => ({
  useCreateFlowStore: (selector: (state: { pendingByDraftId: Record<string, never> }) => unknown) =>
    selector({ pendingByDraftId: {} }),
}));
vi.mock("@/stores/workspace-draft-submission-store", () => ({
  useWorkspaceDraftSubmissionStore: (
    selector: (state: { pendingByDraftId: Record<string, never> }) => unknown,
  ) => selector({ pendingByDraftId: {} }),
}));
vi.mock("@/attachments/workspace-attachments-store", () => ({
  useDraftWorkspaceAttachmentScopeKey: () => "draft-scope",
  useWorkspaceAttachmentScopeKey: () => "workspace-scope",
  useWorkspaceAttachmentsStore: (
    selector: (state: { clearWorkspaceAttachments: () => void }) => unknown,
  ) => selector({ clearWorkspaceAttachments: () => undefined }),
}));
vi.mock("@/workspace-tabs/open-supporting-view", () => ({ openWorkspaceChanges: () => undefined }));
vi.mock("@/composer/draft/input-draft", () => ({
  useAgentInputDraft: (input: { draftKey: string; composer: { lockedWorkingDir?: string } }) => {
    draftInputCall(input);
    const [text, setText] = useState("draft text");
    return {
      composerState: {
        selectedProvider: "codex",
        providerDefinitions: [],
        availableThinkingOptions: [],
        selectedThinkingOptionId: "",
        setThinkingOptionFromUser: () => undefined,
        modeOptions: [],
        selectedMode: "",
        setModeFromUser: () => undefined,
        workingDir: input.composer.lockedWorkingDir ?? "/workspace",
        isModelLoading: false,
        effectiveModelId: null,
        agentControls: { features: [], onSetFeature: () => undefined },
        modelSelectorProviders: [],
        commandDraft: null,
        persistFormPreferences: async () => undefined,
      },
      textSource: { getSnapshot: () => text, subscribe: () => () => undefined },
      textReplacement: { kind: "initial" as const, key: "draft", text },
      attachments: [],
      editText: setText,
      replaceText: setText,
      setAttachments: () => undefined,
      clear: () => undefined,
      isHydrated: true,
      attachmentFocusRequestId: 0,
    };
  },
}));
vi.mock("@/composer/draft/create-flow", () => ({
  useDraftAgentCreateFlow: (options: { handle?: unknown }) => {
    createFlowCall(options);
    return {
      formErrorMessage: null,
      isSubmitting: false,
      submittedStreamItems: [],
      pendingMessageSubmissions: [],
      draftAgent: null,
      handleCreateFromInput,
      continueCreateFromAttempt: vi.fn(),
    };
  },
}));

import { WorkspaceDraftComposer } from "./workspace-tab";

afterEach(() => {
  cleanup();
  draftInputCall.mockClear();
  createFlowCall.mockClear();
  handleCreateFromInput.mockClear();
});

const initialSetup = {
  cwd: "/setup",
  provider: "codex",
  modeId: null,
  model: null,
  thinkingOptionId: null,
  providerOptions: {},
} satisfies WorkspaceDraftTabSetup;
const workspace = {
  serverId: "server-1",
  workspaceId: "workspace-1",
  key: "server-1:workspace-1",
} satisfies WorkspaceRef;

describe("WorkspaceDraftAgentTab draft handoff", () => {
  it("uses initial setup cwd for draft persistence and composer submission", () => {
    const onCreated = vi.fn();
    const { getByTestId, getByRole } = render(
      <WorkspaceDraftComposer
        workspace={workspace}
        tabId="tab-1"
        draftId="draft-1"
        initialSetup={initialSetup}
        isPaneFocused={true}
        editingSession={new ComposerEditingSession()}
        onCreated={onCreated}
      />,
    );

    expect(draftInputCall).toHaveBeenCalledWith(
      expect.objectContaining({
        composer: expect.objectContaining({ lockedWorkingDir: "/setup" }),
      }),
    );
    expect(getByTestId("draft-cwd").textContent).toBe("/setup");
    fireEvent.click(getByRole("button", { name: "submit draft" }));
    expect(handleCreateFromInput).toHaveBeenCalledExactlyOnceWith({
      text: "draft text",
      attachments: [],
      cwd: "/setup",
    });
  });
});
