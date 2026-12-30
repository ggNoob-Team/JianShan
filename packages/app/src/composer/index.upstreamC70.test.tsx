/** @vitest-environment jsdom */
import {
  useState,
  useRef,
  useCallback,
  useEffect,
  type ComponentProps,
  type ReactNode,
} from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { useSessionStore } from "@/stores/session-store";
import { Composer } from "./index";
import { ComposerEditingSession } from "./editing-session";
import { createStore } from "zustand/vanilla";
import type {
  DaemonClient,
  FetchAgentResult,
  FileUploadResult,
} from "@getpaseo/client/internal/daemon-client";
import { FileDropZone } from "@/components/file-drop/file-drop-zone";
import { RetainedPanel } from "@/components/retained-panel";
import { createWorkspaceFileAttachment } from "@/attachments/workspace-file";
import {
  serializeWorkspaceFileDragPayload,
  WORKSPACE_FILE_DRAG_MIME,
} from "@/attachments/workspace-file-drag";
import type { UserComposerAttachment } from "@/attachments/types";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { createUserMessage } from "@/types/stream";
import type { PluginClientSlashCommand } from "@/plugins/client-slash-commands";
import { useComposerInput, type ComposerInput } from "./session";
import {
  applyFailedStartupSettings,
  discardFailedStartupSettings,
  useStagedProviderSwitchStore,
  type LiveAgentSettingsWriter,
} from "./provider-switch";

const ports = vi.hoisted(() => ({
  connected: true,
  covered: false,
  retained: true,
  client: {
    sendAgentMessage: vi.fn<DaemonClient["sendAgentMessage"]>(),
    cancelAgent: vi.fn<DaemonClient["cancelAgent"]>(),
    uploadFile: vi.fn<DaemonClient["uploadFile"]>(),
    applyAgentConfig: vi.fn<NonNullable<LiveAgentSettingsWriter["applyAgentConfig"]>>(),
  },
  archiveSettled: vi.fn(async () => undefined),
  beginCancellation: vi.fn(() => 73),
  settleCancellation: vi.fn(),
  recover:
    vi.fn<(serverId: string, agentId: string, action: "retry" | "discard") => Promise<void>>(),
  plugin: vi.fn<PluginClientSlashCommand["run"]>(),
  toast: { error: vi.fn(), show: vi.fn(), copied: vi.fn() },
  clear: vi.fn(),
  builtin: vi.fn<NonNullable<Props["onClientSlashCommand"]>>(),
  sent: vi.fn(),
  onInputFocus: vi.fn(),
}));
const { client } = ports;
const serverId = "dev";
const agentId = "agent-a";
const workspaceId = "work";
let queryClient: QueryClient;
let session: ComposerEditingSession;
let controls: ComposerInput | null = null;

function Container({ children }: { children?: ReactNode }) {
  return children;
}
vi.mock("@/attachments/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/attachments/service")>()),
  garbageCollectAttachments: vi.fn(async () => undefined),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => (ports.connected ? ports.client : null),
  useHostRuntimeIsConnected: () => ports.connected,
  useHostRuntimeAgentDirectoryStatus: () => ({ status: "ready" }),
  getHostRuntimeStore: () => ({
    whenAgentArchiveSettled: ports.archiveSettled,
    beginAgentCancellation: ports.beginCancellation,
    settleAgentCancellation: ports.settleCancellation,
    recoverFailedStartupSettings: ports.recover,
  }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: [
      { provider: "claude", label: "Claude Code" },
      { provider: "codex", label: "Codex" },
    ],
  }),
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({ settings: { sendBehavior: "interrupt", sendShortcut: "enter" } }),
}));
vi.mock("@/hooks/use-is-dictation-ready", () => ({ useIsDictationReady: () => false }));
vi.mock("@/hooks/use-dictation", () => ({
  useDictation: () => ({
    status: { kind: "idle" },
    isRecording: false,
    isRecordingActive: false,
    isProcessing: false,
    clearStartError: vi.fn(),
  }),
  awaitsDictationDecision: () => false,
}));
vi.mock("@/contexts/voice-context", () => ({ useVoiceOptional: () => null }));
vi.mock("@/hooks/use-image-attachment-picker", () => ({
  useImageAttachmentPicker: () => ({ pickImages: vi.fn() }),
}));
vi.mock("@/hooks/use-file-picker", () => ({ useFilePicker: () => ({ pickFiles: vi.fn() }) }));
vi.mock("@/hooks/harmony-gallery-picker", () => ({ hasHarmonyGalleryPicker: () => false }));
vi.mock("expo-clipboard", () => ({}));
vi.mock("expo-haptics", () => ({
  selectionAsync: vi.fn(),
  impactAsync: vi.fn(),
  ImpactFeedbackStyle: { Light: "light" },
}));
vi.mock("@/desktop/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/desktop/host")>()),
  getDesktopHost: () => null,
  isElectronRuntime: () => false,
}));
vi.mock("@/components/file-drop/file-drop-backdrop", () => ({ FileDropBackdrop: () => null }));
vi.mock("@/navigation/settings-presentation/covers-workspace", () => ({
  useSettingsCoversWorkspace: () => ports.covered,
}));
vi.mock("@/components/attachment-lightbox", () => ({ AttachmentLightbox: () => null }));
vi.mock("@/components/context-window-meter", () => ({ ContextWindowMeter: () => null }));
vi.mock("@/components/ui/autocomplete-popover", () => ({ AutocompletePopover: Container }));
vi.mock("@/hooks/use-agent-autocomplete", () => ({
  useAgentAutocomplete: () => ({ isVisible: false, options: [], onKeyPress: () => false }),
}));
vi.mock("@/git/use-status-query", () => ({ useCheckoutStatusQuery: () => ({ status: null }) }));
vi.mock("@/git/use-pr-status-query", () => ({
  useCheckoutPrStatusQuery: () => ({ forge: "github" }),
}));
vi.mock("@/git/use-forge-search-query", () => ({
  useForgeSearchQuery: () => ({ data: undefined, isFetching: false }),
}));
vi.mock("./github-picker", () => ({ ComposerGithubPicker: () => null }));
vi.mock("@/composer/queue/track", () => ({ ComposerQueueTrack: () => null }));
vi.mock("@/plugins", () => ({
  usePluginAttachmentPicker: () => ({ menuItems: [], picker: null }),
  PluginResourceAttachmentPill: () => null,
}));
vi.mock("@/plugins/registry", () => ({ useInstalledPlugins: () => [] }));
vi.mock("@/plugins/client-slash-commands", () => {
  const commands: PluginClientSlashCommand[] = [
    {
      pluginId: "notes",
      name: "note",
      description: "Save note",
      argumentHint: "message",
      run: ports.plugin,
    },
  ];
  return { usePluginClientSlashCommands: () => commands };
});
vi.mock("@/keyboard", () => ({
  useShortcutKeys: () => null,
  hasSoftwareKeyboard: false,
  useKeyboardFocusSurface: vi.fn(),
  useHardwareKeyboardPresent: () => true,
  supportsConfigurableComposerSendKeys: true,
  useOverlayRegistration: () => ({ ref: vi.fn(), actionScope: null }),
}));
vi.mock("@/actions", () => ({
  ActionScope: Container,
  useActionHandler: vi.fn(),
  useActionScope: () => null,
}));
vi.mock("@/components/ui/tooltip", async () => {
  const { Pressable } = await import("react-native");
  return { Tooltip: Container, TooltipContent: () => null, TooltipTrigger: Pressable };
});
vi.mock("@/components/ui/dropdown-menu", async () => {
  const { Pressable } = await import("react-native");
  return {
    DropdownMenu: Container,
    DropdownMenuTrigger: Pressable,
    DropdownMenuContent: () => null,
    DropdownMenuItem: () => null,
  };
});
vi.mock("@/components/ui/menu", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/menu")>()),
  useMenuContext: () => ({ presentation: "popover", setOpen: vi.fn() }),
}));
vi.mock("@/composer/agent-controls", () => ({
  AgentControls: function InputConsumer() {
    const currentInput = useComposerInput();
    useEffect(() => {
      controls = currentInput;
      return () => {
        controls = null;
      };
    }, [currentInput]);
    return null;
  },
  DraftAgentControls: () => null,
}));

// MessageInput owns the DOM editor. The harness only publishes text and holds the
// draft revision, so late failures cannot silently overwrite the user's next edit.
type Props = ComponentProps<typeof Composer>;
function Draft({ initial = "", ...options }: Partial<Props> & { initial?: string }) {
  const [text] = useState(() => {
    const buffer = createStore<string>(() => initial);
    return { getSnapshot: buffer.getState, subscribe: buffer.subscribe, setState: buffer.setState };
  });
  const [replacement] = useState(() => ({
    kind: "initial" as const,
    key: "initial",
    text: initial,
  }));
  const [attachments, setAttachments] = useState<UserComposerAttachment[]>([]);
  const revision = useRef(0);
  const publishText = useCallback(
    (value: string) => {
      revision.current++;
      text.setState(value);
    },
    [text],
  );
  const getRevision = useCallback(() => revision.current, []);
  return (
    <FileDropZone>
      <Composer
        agentId={agentId}
        serverId={serverId}
        workspaceId={workspaceId}
        editingSession={session}
        isPaneFocused
        cwd="/repo"
        textSource={text}
        textReplacement={replacement}
        onChangeText={publishText}
        getDraftRevision={getRevision}
        attachments={attachments}
        onChangeAttachments={setAttachments}
        onAttentionInputFocus={ports.onInputFocus}
        onMessageSent={ports.sent}
        clearDraft={ports.clear}
        onClientSlashCommand={ports.builtin}
        submitButtonTestID="composer-submit"
        {...options}
      />
    </FileDropZone>
  );
}
function page(props: ComponentProps<typeof Draft> = {}) {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastApiProvider api={ports.toast}>
        <RetainedPanel active={ports.retained}>
          <Draft {...props} />
        </RetainedPanel>
      </ToastApiProvider>
    </QueryClientProvider>
  );
}
function setAgent(id = agentId, running = false) {
  const snapshot: FetchAgentResult["agent"] = {
    id,
    workspaceId,
    provider: "codex",
    cwd: "/repo",
    model: "small",
    status: running ? "running" : "idle",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    lastUserMessageAt: null,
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
    title: id,
    labels: {},
  };
  const record = normalizeAgentSnapshot(snapshot, serverId);
  if (running)
    record.turn = {
      phase: "open",
      turnId: "turn-1",
      startedAt: new Date(0),
      cancellationRequestId: null,
    };
  useSessionStore.getState().setAgents(serverId, (prev) => new Map(prev).set(id, record));
}
function input() {
  const element = screen.getByRole("textbox");
  if (!(element instanceof HTMLTextAreaElement)) throw new Error("Expected web composer textarea");
  return element;
}
function edit(text: string) {
  fireEvent.change(input(), { target: { value: text } });
}
async function send() {
  await act(async () => {
    fireEvent.click(screen.getByTestId("composer-submit"));
  });
}
function key(name: string, ctrlKey = false) {
  fireEvent.keyDown(input(), { key: name, ctrlKey });
}
function readControls() {
  if (!controls) throw new Error("Composer controls must receive the mounted input");
  return controls;
}
function workspaceDrop(id = workspaceId) {
  const payload = serializeWorkspaceFileDragPayload({
    version: 1,
    workspaceId: id,
    serverId,
    attachment: createWorkspaceFileAttachment({ path: "src/routes.ts" }),
  });
  fireEvent.drop(input(), {
    dataTransfer: {
      types: [WORKSPACE_FILE_DRAG_MIME],
      files: [],
      getData: (type: string) => (type === WORKSPACE_FILE_DRAG_MIME ? payload : ""),
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  ports.connected = true;
  ports.retained = true;
  ports.covered = false;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  session = new ComposerEditingSession();
  client.sendAgentMessage.mockResolvedValue({});
  client.cancelAgent.mockResolvedValue(undefined);
  ports.builtin.mockResolvedValue(undefined);
  ports.plugin.mockResolvedValue(undefined);
  ports.recover.mockImplementation(async (id, agent, action) => {
    if (action === "discard") {
      discardFailedStartupSettings(id, agent);
      return;
    }
    await applyFailedStartupSettings({ serverId: id, agentId: agent, client });
  });
  const store = useSessionStore.getState();
  store.initializeSession(serverId, null);
  store.updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: null,
    features: { providerSwitching: true, agentMessageQueue: true },
  });
  setAgent();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  useSessionStore.getState().clearSession(serverId);
  useStagedProviderSwitchStore.getState().clearForServer(serverId);
});

describe("mounted agent composer", () => {
  it("recalls distinct sent messages, yields to an edit and uses the next agent's own history", () => {
    const item = (text: string, id: string) =>
      createUserMessage({ id, text, timestamp: new Date(0) });
    setAgent("agent-b");
    useSessionStore.getState().setAgentStreamTail(
      serverId,
      new Map([
        [agentId, [item("first", "1"), item("latest", "2"), item("latest", "3")]],
        ["agent-b", [item("other", "4")]],
      ]),
    );
    const view = render(page());
    key("ArrowUp");
    expect(input().value).toBe("latest");
    key("ArrowUp");
    expect(input().value).toBe("first");
    key("ArrowDown");
    expect(input().value).toBe("latest");
    key("ArrowDown");
    expect(input().value).toBe("");
    view.rerender(page({ agentId: "agent-b" }));
    key("ArrowUp");
    expect(input().value).toBe("other");
    edit("my edit");
    key("ArrowDown");
    expect(input().value).toBe("my edit");
  });
  it("places a plugin edit over the active selection and revokes retained focus and edit access when covered or unmounted", async () => {
    const view = render(page({ initial: "review red code" }));
    const editor = input();
    const handle = readControls();
    await act(async () => {
      await handle.focus({ selection: { start: 7, end: 10 } });
    });
    expect(document.activeElement).toBe(editor);
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([7, 10]);
    act(() => handle.insertText("blue"));
    expect(editor.value).toBe("review blue code");
    expect(editor.selectionStart).toBe(11);
    expect(ports.onInputFocus).toHaveBeenCalledTimes(1);
    ports.covered = true;
    view.rerender(page());
    expect(handle.isRevealed()).toBe(false);
    expect(handle.isLive()).toBe(true);
    ports.covered = false;
    view.rerender(page({ isPaneFocused: false }));
    expect(handle.isRevealed()).toBe(false);
    view.rerender(page({ submitBehavior: "preserve-and-lock", isSubmitLoading: true }));
    expect(handle.isLocked()).toBe(true);
    view.rerender(page());
    expect(handle.isLocked()).toBe(false);
    expect(handle.isRevealed()).toBe(true);
    ports.retained = false;
    view.rerender(page());
    expect(handle.isLive()).toBe(false);
    expect(handle.isRevealed()).toBe(false);
    ports.retained = true;
    view.rerender(page());
    expect(input()).toBe(editor);
    expect(editor.value).toBe("review blue code");
    expect(handle.isRevealed()).toBe(true);
    view.unmount();
    expect(handle.isLive()).toBe(false);
    expect(handle.isRevealed()).toBe(false);
    expect(controls).toBeNull();
  });
  it("runs built-in aliases locally, releases the failed command and routes the same text literally in message mode", async () => {
    const attempt = Promise.withResolvers<void>();
    ports.builtin.mockReturnValueOnce(attempt.promise);
    const view = render(page({ initial: "/new", blurOnSubmit: true }));
    act(() => input().focus());
    await send();
    expect(ports.builtin).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: "clear", kind: "replace-agent-with-draft" }),
    );
    expect(input().value).toBe("");
    expect(document.activeElement).not.toBe(input());
    expect(ports.clear).toHaveBeenCalledExactlyOnceWith("sent");
    expect(client.sendAgentMessage).not.toHaveBeenCalled();
    await act(async () => attempt.reject(new Error("Archive locked")));
    expect(screen.getByTestId("composer-error").textContent).toContain("Archive locked");
    edit("/exit");
    await send();
    expect(ports.builtin).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "archive-agent" }),
    );
    expect(screen.queryByTestId("composer-error")).toBeNull();
    view.rerender(page({ inputMode: "message" }));
    edit("/exit");
    await send();
    expect(ports.builtin).toHaveBeenCalledTimes(2);
    expect(client.sendAgentMessage).toHaveBeenCalledExactlyOnceWith(
      agentId,
      "/exit",
      expect.objectContaining({ activeTurnBehavior: "interrupt", attachments: [] }),
    );
  });
  it("blocks plugin commands with a workspace attachment, then runs the arguments only after removal", async () => {
    const view = render(page({ initial: "/note   hello world" }));
    await act(async () => {
      await Promise.resolve();
      workspaceDrop("other");
    });
    expect(session.hasAttachments()).toBe(false);
    workspaceDrop();
    workspaceDrop();
    expect(session.hasAttachments()).toBe(true);
    expect(screen.getAllByTestId("composer-workspace-file-attachment-pill")).toHaveLength(1);
    await send();
    expect(screen.getByTestId("composer-error").textContent).toContain(
      "Remove attachments to run /note.",
    );
    expect(input().value).toBe("/note   hello world");
    expect(ports.plugin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove file attachment" }));
    expect(session.hasAttachments()).toBe(false);
    expect(input().value).toBe("/note   hello world");
    await act(async () => key("Enter"));
    expect(ports.plugin).toHaveBeenCalledExactlyOnceWith("hello world");
    expect(client.sendAgentMessage).not.toHaveBeenCalled();
    expect(input().value).toBe("");
    expect(screen.queryByTestId("composer-error")).toBeNull();
    workspaceDrop();
    expect(session.hasAttachments()).toBe(true);
    view.unmount();
    expect(session.hasAttachments()).toBe(false);
  });
  it("locks the tray during an upload and clears the failed placeholder before retrying", async () => {
    const pending = Promise.withResolvers<FileUploadResult>();
    client.uploadFile.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
      requestId: "r2",
      error: null,
      file: {
        type: "uploaded_file",
        id: "upload-2",
        fileName: "report.txt",
        mimeType: "text/plain",
        size: 0,
        path: "/uploads/report.txt",
      },
    });
    render(page({ initial: "check this" }));
    const file = new File([], "report.txt", { type: "text/plain" });
    function drop() {
      fireEvent.drop(input(), {
        dataTransfer: { files: [file], types: ["Files"], getData: () => "" },
      });
    }
    await act(async () => {
      await Promise.resolve();
      drop();
    });
    expect(screen.getByTestId("composer-pending-file-attachment").textContent).toContain(
      "report.txt",
    );
    expect(session.hasAttachments()).toBe(true);
    await act(async () => {
      drop();
      workspaceDrop();
    });
    expect(client.uploadFile).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("composer-workspace-file-attachment-pill")).toBeNull();
    await act(async () => pending.resolve({ requestId: "r1", error: "Storage full", file: null }));
    expect(ports.toast.error).toHaveBeenCalledExactlyOnceWith("Storage full");
    expect(screen.queryByTestId("composer-pending-file-attachment")).toBeNull();
    expect(session.hasAttachments()).toBe(false);
    await act(async () => drop());
    expect(client.uploadFile).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("composer-file-attachment-pill").textContent).toContain("report.txt");
    await send();
    expect(client.sendAgentMessage).toHaveBeenLastCalledWith(
      agentId,
      "check this",
      expect.objectContaining({
        attachments: [expect.objectContaining({ id: "upload-2", fileName: "report.txt" })],
      }),
    );
  });
  it("keeps optimistic history scoped to the pending transport and restores only an unchanged draft", async () => {
    const pending = Promise.withResolvers<Awaited<ReturnType<DaemonClient["sendAgentMessage"]>>>();
    client.sendAgentMessage.mockReturnValueOnce(pending.promise);
    render(page({ initial: "first attempt" }));
    await send();
    expect(input().value).toBe("");
    const history = () =>
      useSessionStore.getState().sessions[serverId].agentStreamTail.get(agentId) ?? [];
    expect(history()).toMatchObject([{ kind: "user_message", text: "first attempt" }]);
    edit("newer local edit");
    await act(async () => pending.reject(new Error("Transport failed")));
    expect(screen.getByTestId("composer-error").textContent).toContain("Transport failed");
    expect(history()).toEqual([]);
    expect(input().value).toBe("newer local edit");
    client.sendAgentMessage.mockRejectedValueOnce(new Error("Still offline"));
    await send();
    expect(input().value).toBe("newer local edit");
    expect(screen.getByTestId("composer-error").textContent).toContain("Still offline");
    await send();
    expect(history()).toMatchObject([{ kind: "user_message", text: "newer local edit" }]);
    expect(screen.queryByTestId("composer-error")).toBeNull();
    expect(ports.clear).toHaveBeenCalledExactlyOnceWith("sent");
  });
  it("queues without interrupting then settles cancellation against the original agent after switching tabs", async () => {
    setAgent(agentId, true);
    setAgent("agent-b");
    const view = render(page({ initial: "follow up" }));
    await act(async () => key("Enter", true));
    expect(client.sendAgentMessage).toHaveBeenCalledExactlyOnceWith(
      agentId,
      "follow up",
      expect.objectContaining({ activeTurnBehavior: "queue", attachments: [] }),
    );
    expect(ports.sent).not.toHaveBeenCalled();
    expect(input().value).toBe("");
    const pending = Promise.withResolvers<void>();
    client.cancelAgent.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "Stop agent" }));
    expect(ports.beginCancellation).toHaveBeenCalledExactlyOnceWith(serverId, agentId);
    expect(client.cancelAgent).toHaveBeenCalledExactlyOnceWith(agentId);
    expect(ports.settleCancellation).not.toHaveBeenCalled();
    view.rerender(page({ agentId: "agent-b" }));
    await act(async () => pending.reject(new Error("Already finished")));
    expect(ports.toast.error).toHaveBeenCalledExactlyOnceWith("Already finished");
    expect(ports.settleCancellation).toHaveBeenCalledExactlyOnceWith(serverId, agentId, 73);
    expect(screen.queryByRole("button", { name: "Stop agent" })).toBeNull();
  });
  it("cancels a staged provider change, retries a failed settings write and discards only this agent's error", async () => {
    const store = useStagedProviderSwitchStore.getState();
    store.stage(serverId, agentId, {
      provider: "claude",
      model: "sonnet",
      modeId: null,
      thinkingOptionId: null,
      providerOptions: {},
    });
    render(page());
    expect(screen.getByTestId("staged-provider-switch-banner").textContent).toContain(
      "Switching to Claude Code on next message",
    );
    act(() => setAgent(agentId, true));
    expect(screen.getByTestId("staged-provider-switch-banner").textContent).toContain(
      "Will switch to Claude Code after this turn",
    );
    fireEvent.click(screen.getByTestId("cancel-staged-provider-switch"));
    expect(screen.queryByTestId("staged-provider-switch-banner")).toBeNull();
    expect(useStagedProviderSwitchStore.getState().stagedByKey.size).toBe(0);
    const failed = {
      provider: "codex",
      bundle: { modelId: "small" },
      errorMessage: "Model unavailable",
    };
    act(() => {
      store.setFailedStartupSettings(serverId, agentId, failed);
      store.setFailedStartupSettings(serverId, "agent-b", failed);
    });
    client.applyAgentConfig.mockRejectedValueOnce(new Error("Permission denied"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("retry-failed-startup-settings"));
    });
    expect(client.applyAgentConfig).toHaveBeenCalledExactlyOnceWith(
      agentId,
      { modelId: "small" },
      { expectedProvider: "codex" },
    );
    expect(screen.getByTestId("composer-error").textContent).toContain("Permission denied");
    await act(async () => {
      fireEvent.click(screen.getByTestId("dismiss-failed-startup-settings"));
    });
    expect(ports.recover.mock.calls).toEqual([
      [serverId, agentId, "retry"],
      [serverId, agentId, "discard"],
    ]);
    expect(screen.queryByTestId("composer-error")).toBeNull();
    expect(
      useStagedProviderSwitchStore.getState().failedStartupSettingsByKey.get("dev:agent-b"),
    ).toEqual(failed);
  });
});
