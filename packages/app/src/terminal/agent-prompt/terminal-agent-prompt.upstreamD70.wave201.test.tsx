// @vitest-environment jsdom
import type { DaemonClient, WaitForFinishResult } from "@getpaseo/client/internal/daemon-client";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  useCallback,
  type ChangeEvent,
  type KeyboardEvent,
  type ComponentProps,
  type PropsWithChildren,
} from "react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CombinedModelSelector } from "@/components/combined-model-selector";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import type { FormPreferences } from "@/create-agent-preferences/preferences";
import type { FormPreferenceUpdate } from "@/create-agent-preferences/service";
import { i18n } from "@/i18n/i18next";
import { useSessionStore, type Agent } from "@/stores/session-store";
import type { TerminalCommandExecutionResult, TerminalCommandExecutor } from "./operator-loop";
import type { TerminalOperatorClient } from "./operator-session";
import { TerminalAgentPrompt } from "./terminal-agent-prompt";

vi.mock("@/i18n/i18next", async () => {
  const { createInstance } = await import("i18next");
  const { en } = await import("@/i18n/resources/en");
  const instance = createInstance();
  await instance.init({ lng: "en", resources: { en: { translation: en } } });
  return { i18n: instance };
});

// Only adapt the native controls. The prompt, panel, selection form, operator loop,
// command assessment and background session lifecycle are the application implementations.
vi.mock("react-native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native")>()),
  Keyboard: { dismiss: vi.fn() },
  Modal: ({ visible, children }: PropsWithChildren<{ visible: boolean }>) =>
    visible ? <section>{children}</section> : null,
  View: ({ testID, children }: PropsWithChildren<{ testID?: string }>) => (
    <div data-testid={testID}>{children}</div>
  ),
  Text: ({ testID, children }: PropsWithChildren<{ testID?: string }>) => (
    <span data-testid={testID}>{children}</span>
  ),
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));
vi.mock("@/components/ui/scroll-view", () => ({
  ScrollView: ({ children }: PropsWithChildren) => <div>{children}</div>,
}));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span role="progressbar" />,
}));
vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({ disabled, onPress }: { disabled: boolean; onPress: () => void }) => (
    <button type="button" disabled={disabled} onClick={onPress} aria-label="Backdrop" />
  ),
}));
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <span>{text}</span>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    accessibilityLabel,
    children,
    testID,
    disabled,
    loading,
    onPress,
  }: PropsWithChildren<{
    accessibilityLabel?: string;
    testID?: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }>) => (
    <button
      type="button"
      aria-label={accessibilityLabel}
      data-testid={testID}
      disabled={disabled || loading}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));

interface EditorProps {
  initialValue: string;
  editable: boolean;
  placeholder: string;
  onSubmitEditing: () => void;
  onChangeText: (text: string) => void;
}
vi.mock("@/components/ui/form-field", async () => {
  const { forwardRef, useImperativeHandle, useState } = await import("react");
  const FormTextInput = forwardRef<Pick<EditingTextInputHandle, "reset">, EditorProps>(
    function Editor({ initialValue, placeholder, editable, onChangeText, onSubmitEditing }, ref) {
      const [value, setValue] = useState(initialValue);
      useImperativeHandle(ref, () => ({ reset: () => setValue("") }), []);
      const handleChange = useCallback(
        (event: ChangeEvent<HTMLInputElement>) => {
          setValue(event.target.value);
          onChangeText(event.target.value);
        },
        [onChangeText],
      );
      const handleKey = useCallback(
        (event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key === "Enter") onSubmitEditing();
        },
        [onSubmitEditing],
      );
      return (
        <input
          value={value}
          placeholder={placeholder}
          disabled={!editable}
          onChange={handleChange}
          onKeyDown={handleKey}
        />
      );
    },
  );
  return { FormTextInput };
});

function ModelPicker({
  providers,
  selectedModel,
  disabled,
  onSelect,
}: ComponentProps<typeof CombinedModelSelector>) {
  const choices = providers.flatMap((entry) =>
    entry.modelSelection.kind === "models" ? entry.modelSelection.rows : [],
  );
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      const row = choices.find((choice) => choice.modelId === event.target.value);
      if (row) onSelect(row.provider, row.modelId);
    },
    [choices, onSelect],
  );
  return (
    <select
      aria-label="Operator model"
      disabled={disabled}
      value={selectedModel}
      onChange={handleChange}
    >
      {/* An empty selection delegates to the provider, not the first catalog entry. */}
      <option value="" disabled>
        Provider default
      </option>
      {choices.map((choice) => (
        <option key={choice.favoriteKey} value={choice.modelId}>
          {choice.modelLabel}
        </option>
      ))}
    </select>
  );
}
vi.mock("@/components/combined-model-selector", () => ({ CombinedModelSelector: ModelPicker }));

const catalog: ProviderSnapshotEntry[] = [
  {
    provider: "codex",
    status: "ready",
    enabled: true,
    models: [
      { provider: "codex", id: "quick", label: "Quick", isDefault: true },
      { provider: "codex", id: "review", label: "Review" },
    ],
  },
  {
    provider: "claude",
    status: "ready",
    enabled: true,
    models: [{ provider: "claude", id: "alternate", label: "Alternate", isDefault: true }],
  },
];
const runtime = { connected: true, loading: false };
let preferences: FormPreferences = {};
vi.mock("@/hooks/use-form-preferences", async () => {
  const { mergeProviderPreferences } = await import("@/create-agent-preferences/preferences");
  return {
    mergeProviderPreferences,
    useFormPreferences: () => ({
      preferences,
      isLoading: false,
      updatePreferences: async (update: FormPreferenceUpdate) => {
        preferences =
          typeof update === "function" ? update(preferences) : { ...preferences, ...update };
        return preferences;
      },
    }),
  };
});
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: catalog,
    isLoading: runtime.loading,
    isRefreshing: false,
    error: null,
  }),
}));

function createHost() {
  return {
    supportsBackgroundWorkspaces: vi.fn(() => true),
    createWorkspace: vi
      .fn<TerminalOperatorClient["createWorkspace"]>()
      .mockResolvedValue({ workspace: { id: "hidden" }, agent: { id: "helper" } }),
    setAgentModel: vi.fn<TerminalOperatorClient["setAgentModel"]>().mockResolvedValue(undefined),
    archiveWorkspace: vi.fn<TerminalOperatorClient["archiveWorkspace"]>().mockResolvedValue({}),
    sendAgentMessage: vi.fn<DaemonClient["sendAgentMessage"]>().mockResolvedValue({}),
    waitForFinish: vi.fn<DaemonClient["waitForFinish"]>(),
    cancelAgent: vi.fn<DaemonClient["cancelAgent"]>().mockResolvedValue(undefined),
  } satisfies TerminalOperatorClient &
    Pick<DaemonClient, "sendAgentMessage" | "waitForFinish" | "cancelAgent">;
}
let host: ReturnType<typeof createHost>;
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => (runtime.connected ? host : null),
  useHostRuntimeIsConnected: () => runtime.connected,
}));

const serverId = "prompt-201";
function workspaceAgent(id: string, model: string, activity: number): Agent {
  const timestamp = new Date(activity);
  return {
    id,
    serverId,
    provider: "codex",
    workspaceId: "work",
    model,
    cwd: "/work",
    title: id,
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: timestamp,
    updatedAt: timestamp,
    lastActivityAt: timestamp,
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
    parentAgentId: null,
    labels: {},
  };
}

function mountPrompt() {
  const execute = vi
    .fn<TerminalCommandExecutor>()
    .mockRejectedValue(new Error("Unexpected terminal dispatch"));
  const prompt = () => (
    <I18nextProvider i18n={i18n}>
      <TerminalAgentPrompt
        serverId={serverId}
        workspaceId="work"
        workspaceDirectory="/work"
        projectId={null}
        runCommands={execute}
      />
    </I18nextProvider>
  );
  const view = render(prompt());
  const editor = screen.getByRole<HTMLInputElement>("textbox");
  const send = screen.getByTestId<HTMLButtonElement>("terminal-agent-prompt-send");
  const picker = screen.getByRole<HTMLSelectElement>("combobox");
  return {
    editor,
    send,
    picker,
    execute,
    unmount: view.unmount,
    refresh: () => view.rerender(prompt()),
    submit(text: string) {
      fireEvent.change(editor, { target: { value: text } });
      fireEvent.click(send);
    },
  };
}
function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
function idle(lastMessage: string): WaitForFinishResult {
  return { status: "idle", lastMessage, final: null, error: null };
}
function plan(...commands: string[]) {
  return idle(JSON.stringify({ action: "run", commands }));
}
function finish(conclusion: string) {
  return idle(JSON.stringify({ action: "finish", conclusion }));
}
function click(action: string) {
  fireEvent.click(screen.getByTestId(`terminal-operator-${action}`));
}
async function expectStage(label: string) {
  await waitFor(() =>
    expect(screen.getByTestId("terminal-operator-stage").textContent).toBe(label),
  );
}
function expectRound(number: number, status: string, command: string) {
  const card = within(screen.getByTestId(`terminal-operator-round-${number}`));
  expect(card.getByText(status).textContent).toBe(status);
  expect(card.getByText(command).textContent).toBe(command);
}
async function expectFailure(message: string) {
  await expectStage("Failed");
  expect(screen.getByTestId("terminal-operator-error").textContent).toBe(message);
  expect(screen.queryByTestId("terminal-operator-cancel")).toBeNull();
}

beforeEach(() => {
  useSessionStore.getState().clearSession(serverId);
  host = createHost();
  preferences = { provider: "codex" };
  runtime.connected = true;
  runtime.loading = false;
  useSessionStore.getState().initializeSession(serverId, null);
});
afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(serverId);
});

describe("terminal prompt session ownership", () => {
  it("takes the focused workspace model, retries a failed model change and replaces only the isolated operator on provider switch", async () => {
    const store = useSessionStore.getState();
    store.setAgents(
      serverId,
      new Map([
        ["focused", workspaceAgent("focused", "review", 1)],
        ["newer", workspaceAgent("newer", "quick", 2)],
      ]),
    );
    store.setFocusedAgentId(serverId, "focused");
    host.waitForFinish
      .mockResolvedValueOnce(finish("First reply"))
      .mockResolvedValueOnce(finish("Changed model"))
      .mockResolvedValueOnce(finish("New provider"));
    const { submit, picker, editor, send, unmount } = mountPrompt();
    expect(picker.value).toBe("review");
    submit("  explain the directory  ");
    await expectStage("Done");
    expect(host.createWorkspace.mock.calls[0]?.[0]).toMatchObject({
      background: true,
      agent: { config: { cwd: "/work", model: "review", provider: "codex" } },
    });
    expect(host.createWorkspace.mock.calls[0]?.[0].source).toEqual({
      kind: "directory",
      path: "/work",
    });
    expect(host.sendAgentMessage.mock.calls[0]?.[1].split("\n").at(-1)).toBe(
      "explain the directory",
    );
    expect(editor.value).toBe("");
    click("close");
    host.setAgentModel.mockRejectedValueOnce(new Error("model is warming up"));
    fireEvent.change(picker, { target: { value: "quick" } });
    submit("retry on quick");
    await expectFailure("model is warming up");
    expect(editor.value).toBe("retry on quick");
    expect(host.sendAgentMessage).toHaveBeenCalledTimes(1);
    click("close");
    fireEvent.click(send);
    await expectStage("Done");
    expect(host.setAgentModel.mock.calls).toEqual([
      ["helper", "quick"],
      ["helper", "quick"],
    ]);
    expect(host.createWorkspace).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("terminal-operator-summary").textContent).toBe("Changed model");
    click("close");
    host.archiveWorkspace.mockRejectedValueOnce(new Error("old workspace already gone"));
    host.createWorkspace.mockResolvedValueOnce({
      workspace: { id: "second-work" },
      agent: { id: "second-helper" },
    });
    fireEvent.change(picker, { target: { value: "alternate" } });
    submit("ask the other provider");
    await expectStage("Done");
    expect(host.archiveWorkspace.mock.calls).toEqual([["hidden"]]);
    expect(host.createWorkspace.mock.calls[1]?.[0].agent?.config).toMatchObject({
      provider: "claude",
      model: "alternate",
    });
    expect(host.sendAgentMessage.mock.calls.map(([id]) => id)).toEqual([
      "helper",
      "helper",
      "second-helper",
    ]);
    expect(store.getSession(serverId)?.agents.get("focused")?.model).toBe("review");
    unmount();
    expect(host.cancelAgent.mock.calls).toEqual([["second-helper"]]);
    expect(host.archiveWorkspace.mock.calls).toEqual([["hidden"], ["second-work"]]);
  });

  it("gates disconnected, loading and blank input, then preserves a draft across host and creation failures", async () => {
    runtime.connected = false;
    const { editor, send, refresh, execute } = mountPrompt();
    expect(editor.disabled).toBe(true);
    expect(editor.placeholder).toBe("Select a model");
    runtime.connected = true;
    runtime.loading = true;
    refresh();
    fireEvent.change(editor, { target: { value: "explain this terminal" } });
    expect(send.disabled).toBe(true);
    runtime.loading = false;
    refresh();
    expect(send.disabled).toBe(false);
    fireEvent.change(editor, { target: { value: "  " } });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(host.createWorkspace).not.toHaveBeenCalled();
    expect(send.disabled).toBe(true);
    host.supportsBackgroundWorkspaces.mockReturnValueOnce(false);
    fireEvent.change(editor, { target: { value: "explain this terminal" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    await expectFailure(
      "This host does not support isolated sessions. Update the host to use the terminal operator.",
    );
    expect(host.createWorkspace).not.toHaveBeenCalled();
    click("close");
    expect(screen.queryByTestId("terminal-operator-panel")).toBeNull();
    host.createWorkspace.mockResolvedValueOnce({ workspace: null, error: "quota reached" });
    fireEvent.click(send);
    await expectFailure("Could not start the isolated analysis session: quota reached");
    expect(editor.value).toBe("explain this terminal");
    expect(host.sendAgentMessage).not.toHaveBeenCalled();
    click("close");
    host.waitForFinish.mockResolvedValueOnce(idle("  NO_COMMAND  "));
    fireEvent.click(send);
    await expectStage("Done");
    expect(screen.getByTestId("terminal-operator-summary").textContent).toBe(
      "(no conclusion returned)",
    );
    expect(editor.value).toBe("");
    expect(send.disabled).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  });

  it("archives a workspace that arrives after unmount without addressing its newly created agent", async () => {
    const pending = deferred<Awaited<ReturnType<TerminalOperatorClient["createWorkspace"]>>>();
    host.createWorkspace.mockReturnValueOnce(pending.promise);
    const { submit, unmount, send, editor } = mountPrompt();
    submit("inspect current path");
    expect(screen.getByTestId("terminal-operator-stage").textContent).toBe(
      "Starting the analysis session…",
    );
    expect(editor.disabled).toBe(true);
    expect(send.disabled).toBe(true);
    fireEvent.click(send);
    expect(host.createWorkspace).toHaveBeenCalledTimes(1);
    unmount();
    expect(host.archiveWorkspace).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve({ workspace: { id: "late" }, agent: { id: "late-agent" } });
    });
    expect(host.archiveWorkspace.mock.calls).toEqual([["late"]]);
    expect(host.cancelAgent).not.toHaveBeenCalled();
    expect(host.sendAgentMessage).not.toHaveBeenCalled();
  });

  it("keeps cancellation visible if creation fails before the workspace directory has loaded", async () => {
    useSessionStore.getState().clearSession(serverId);
    const pending = deferred<Awaited<ReturnType<TerminalOperatorClient["createWorkspace"]>>>();
    host.createWorkspace.mockReturnValueOnce(pending.promise);
    const { submit, send, editor, unmount, picker } = mountPrompt();
    await waitFor(() => expect(picker.disabled).toBe(false));
    expect(picker.value).toBe("");
    expect(picker.selectedOptions.item(0)?.textContent).toBe("Provider default");
    submit("inspect the startup environment");
    await expectStage("Starting the analysis session…");
    const config = host.createWorkspace.mock.calls[0]?.[0].agent?.config;
    expect(config).toMatchObject({
      provider: "codex",
      cwd: "/work",
      title: "Terminal operator",
    });
    expect(config).not.toHaveProperty("model");
    expect(
      within(screen.getByTestId("terminal-operator-panel")).getByText("codex").textContent,
    ).toBe("codex");
    click("cancel");
    await act(async () => {
      pending.resolve({ workspace: null, error: "host became unavailable" });
    });
    await expectStage("Canceled");
    expect(screen.queryByTestId("terminal-operator-error")).toBeNull();
    expect(editor.value).toBe("inspect the startup environment");
    expect(send.disabled).toBe(false);
    unmount();
    expect(host.sendAgentMessage).not.toHaveBeenCalled();
    expect(host.cancelAgent).not.toHaveBeenCalled();
    expect(host.archiveWorkspace).not.toHaveBeenCalled();
  });

  it("cancels during creation, then reuses the completed session only on an explicit retry", async () => {
    const pending = deferred<Awaited<ReturnType<TerminalOperatorClient["createWorkspace"]>>>();
    host.createWorkspace.mockReturnValueOnce(pending.promise);
    const { submit, send, editor, picker } = mountPrompt();
    await waitFor(() => expect(picker.disabled).toBe(false));
    expect(picker.value).toBe("");
    fireEvent.change(picker, { target: { value: "quick" } });
    await waitFor(() => expect(picker.value).toBe("quick"));
    submit("describe output");
    await expectStage("Starting the analysis session…");
    expect(host.createWorkspace.mock.calls[0]?.[0].agent?.config).toMatchObject({
      provider: "codex",
      model: "quick",
      cwd: "/work",
      title: "Terminal operator",
    });
    expect(
      within(screen.getByTestId("terminal-operator-panel")).getByText("quick").textContent,
    ).toBe("quick");
    click("cancel");
    await act(async () => {
      pending.resolve({ workspace: { id: "ready" }, agent: { id: "ready-agent" } });
    });
    await expectStage("Canceled");
    expect(host.sendAgentMessage).not.toHaveBeenCalled();
    expect(host.cancelAgent).not.toHaveBeenCalled();
    expect(editor.value).toBe("describe output");
    click("close");
    host.waitForFinish.mockResolvedValueOnce(finish("Recovered"));
    fireEvent.click(send);
    await expectStage("Done");
    expect(host.createWorkspace).toHaveBeenCalledTimes(1);
    expect(host.setAgentModel).not.toHaveBeenCalled();
    expect(host.waitForFinish.mock.calls).toEqual([["ready-agent", 120000]]);
    expect(screen.getByTestId("terminal-operator-summary").textContent).toBe("Recovered");
  });
});

describe("operator progress, retries and handoff", () => {
  it("distinguishes reply failures and leaves the original request ready to retry in the same session", async () => {
    host.waitForFinish
      .mockResolvedValueOnce({ status: "permission", error: null, final: null, lastMessage: null })
      .mockResolvedValueOnce({
        status: "error",
        error: "worker stopped",
        final: null,
        lastMessage: null,
      })
      .mockResolvedValueOnce({ status: "error", error: null, final: null, lastMessage: null })
      .mockResolvedValueOnce({ status: "timeout", error: null, final: null, lastMessage: null })
      .mockResolvedValueOnce(idle('{"action":"run","commands":[]}'))
      .mockResolvedValueOnce(finish("No changes needed"));
    const { submit, send, editor, execute } = mountPrompt();
    submit("check project state");
    for (const reason of [
      "The agent is waiting for permission",
      "worker stopped",
      "The agent could not plan commands",
      "Timed out waiting for the agent to plan commands",
      "The agent returned an invalid command plan",
    ]) {
      await expectFailure(reason);
      expect(editor.value).toBe("check project state");
      expect(send.disabled).toBe(false);
      click("close");
      fireEvent.click(send);
    }
    await expectStage("Done");
    expect(host.createWorkspace).toHaveBeenCalledTimes(1);
    expect(host.waitForFinish).toHaveBeenCalledTimes(6);
    expect(execute).not.toHaveBeenCalled();
    expect(editor.value).toBe("");
    expect(screen.getByTestId("terminal-operator-summary").textContent).toBe("No changes needed");
    expect(screen.queryByTestId("terminal-operator-error")).toBeNull();
  });

  it("keeps blocked and rejected rounds distinct from the later approved batch and its output", async () => {
    host.waitForFinish
      .mockResolvedValueOnce(plan("pwd\nls"))
      .mockResolvedValueOnce(plan("npm run build"))
      .mockResolvedValueOnce(plan("pwd", "npm run preview"))
      .mockResolvedValueOnce(finish("Preview ready"));
    const { submit, execute, picker } = mountPrompt();
    const terminal = deferred<TerminalCommandExecutionResult>();
    execute.mockReturnValueOnce(terminal.promise);
    submit("prepare a preview");
    await expectStage("Waiting for approval…");
    const blocked = within(screen.getByTestId("terminal-operator-round-1"));
    expect(blocked.getByText("Blocked by safety gate").textContent).toBe("Blocked by safety gate");
    expect(host.sendAgentMessage.mock.calls[1]?.[1]).toContain("commands must be a single line");
    expectRound(2, "Awaiting approval", "npm run build");
    expect(picker.disabled).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    click("reject");
    await screen.findByTestId("terminal-operator-round-3");
    expectRound(2, "Rejected", "npm run build");
    expectRound(3, "Awaiting approval", "npm run preview");
    expect(host.sendAgentMessage.mock.calls[2]?.[1]).toContain("The user rejected these commands");
    expect(execute).not.toHaveBeenCalled();
    click("approve");
    await waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    expect(execute.mock.calls[0]?.[0]).toEqual(["pwd", "npm run preview"]);
    expectRound(3, "Running", "pwd");
    expect(screen.queryByTestId("terminal-operator-approve")).toBeNull();
    await act(async () => {
      terminal.resolve({ output: "/work\npreview ready", canceled: false });
    });
    await expectStage("Done");
    expectRound(3, "Completed", "npm run preview");
    expect(screen.getAllByTestId(/^terminal-operator-round-/)).toHaveLength(3);
    expect(host.sendAgentMessage.mock.calls[3]?.[1]).toContain(
      "Captured output:\n/work\npreview ready",
    );
    expect(screen.getByTestId("terminal-operator-summary").textContent).toBe("Preview ready");
    expect(picker.disabled).toBe(false);
  });

  it("keeps completed output when the user reopens handoff details and cancels the next dispatch", async () => {
    const terminal = deferred<TerminalCommandExecutionResult>();
    host.waitForFinish
      .mockResolvedValueOnce(plan("pwd"))
      .mockResolvedValueOnce(plan("npm run preview"));
    const { submit, execute, editor } = mountPrompt();
    execute
      .mockResolvedValueOnce({ output: "/work", canceled: false })
      .mockImplementationOnce((_commands, options) => {
        options.onAwaitingInput("Choose a preview target");
        return terminal.promise;
      });
    submit("choose preview target");
    await expectStage("Waiting for approval…");
    click("approve");
    await screen.findByTestId("terminal-agent-handoff");
    expect(screen.queryByTestId("terminal-operator-panel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    await expectStage("Waiting for your input in the terminal…");
    expect(screen.getByTestId("terminal-operator-handoff").textContent).toContain(
      "Choose a preview target",
    );
    expectRound(1, "Completed", "pwd");
    expectRound(2, "Running", "npm run preview");
    click("close");
    expect(screen.queryByTestId("terminal-operator-panel")).toBeNull();
    fireEvent.click(screen.getByTestId("terminal-agent-handoff-cancel"));
    expect(execute.mock.calls[1]?.[1].signal.aborted).toBe(true);
    await act(async () => {
      terminal.resolve({ output: "late result", canceled: false });
    });
    await expectStage("Canceled");
    expectRound(1, "Completed", "pwd");
    expect(screen.getByTestId("terminal-operator-round-1").textContent).toContain("/work");
    expectRound(2, "Canceled", "npm run preview");
    expect(screen.queryByText("late result")).toBeNull();
    expect(host.cancelAgent.mock.calls).toEqual([["helper"]]);
    expect(host.sendAgentMessage).toHaveBeenCalledTimes(2);
    expect(editor.value).toBe("choose preview target");
    expect(editor.disabled).toBe(false);
  });

  it("releases an outstanding reply wait on cancel and ignores the obsolete plan after a new run finishes", async () => {
    const old = deferred<WaitForFinishResult>();
    host.waitForFinish
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(finish("New request complete"));
    host.cancelAgent.mockRejectedValueOnce(new Error("agent already idle"));
    const { submit, execute, editor } = mountPrompt();
    submit("first request");
    await expectStage("Planning commands…");
    expect(host.waitForFinish.mock.calls).toEqual([["helper", 120000]]);
    click("cancel");
    await waitFor(() => expect(editor.disabled).toBe(false));
    await expectStage("Canceled");
    expect(host.cancelAgent.mock.calls).toEqual([["helper"]]);
    click("close");
    submit("second request");
    await expectStage("Done");
    await act(async () => {
      old.resolve(plan("pwd"));
    });
    expect(execute).not.toHaveBeenCalled();
    expect(host.createWorkspace).toHaveBeenCalledTimes(1);
    expect(host.sendAgentMessage).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("terminal-operator-summary").textContent).toBe(
      "New request complete",
    );
    expect(screen.queryByTestId("terminal-operator-round-1")).toBeNull();
    expect(editor.value).toBe("");
  });

  it("settles a waiting approval on unmount using the current host client, not the replaced connection", async () => {
    host.waitForFinish.mockResolvedValueOnce(plan("npm run preview"));
    const previous = host;
    const { submit, execute, refresh, unmount } = mountPrompt();
    submit("preview the project");
    await expectStage("Waiting for approval…");
    expectRound(1, "Awaiting approval", "npm run preview");
    host = createHost();
    refresh();
    await act(async () => {
      unmount();
    });
    expect(previous.cancelAgent).not.toHaveBeenCalled();
    expect(previous.archiveWorkspace).not.toHaveBeenCalled();
    expect(host.cancelAgent.mock.calls).toEqual([["helper"]]);
    expect(host.archiveWorkspace.mock.calls).toEqual([["hidden"]]);
    expect(previous.sendAgentMessage).toHaveBeenCalledTimes(1);
    expect(host.sendAgentMessage).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
});
