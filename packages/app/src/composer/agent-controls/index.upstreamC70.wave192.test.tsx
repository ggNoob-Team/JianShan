// @vitest-environment jsdom

import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type {
  AgentMode,
  AgentOptionControl,
  AgentProviderNotice,
  ProviderSnapshotEntry,
} from "@getpaseo/protocol/agent-types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionRegistryProvider, createActionRegistry, createActionScopeStore } from "@/actions";
import { clearLiveAgentMutationsForServer } from "@/composer/agent-mutations";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import { captureStagedProviderSwitch, clearStagedProviderSwitch } from "@/composer/provider-switch";
import { ComposerInputProvider, type ComposerInput } from "@/composer/session";
import { ToastProvider } from "@/contexts/toast-context";
import {
  createAgentPreferencesService,
  CreateAgentPreferencesService,
} from "@/create-agent-preferences/service";
import type { FormPreferences } from "@/create-agent-preferences/preferences";
import { createKeybindingRegistry, KeybindingRegistryProvider } from "@/keyboard";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { TURN_LIVENESS_IDLE } from "@/timeline/turn-liveness";
import { AgentControls } from "./index";

interface FixtureHost {
  client: DaemonClient | null;
  entries: ProviderSnapshotEntry[];
  refreshing: boolean;
  listeners: Set<() => void>;
  refresh: ReturnType<typeof vi.fn<(providers: string[]) => Promise<void>>>;
  refetchIfStale: ReturnType<typeof vi.fn>;
}
const host = vi.hoisted<FixtureHost>(() => ({
  refreshing: false,
  listeners: new Set(),
  entries: Array<ProviderSnapshotEntry>(),
  client: null,
  refresh: vi.fn<(providers: string[]) => Promise<void>>(),
  refetchIfStale: vi.fn(),
}));
function subscribeCatalog(listener: () => void) {
  host.listeners.add(listener);
  return () => {
    host.listeners.delete(listener);
  };
}
function publishCatalog(entries: ProviderSnapshotEntry[], refreshing = false) {
  host.entries = entries;
  host.refreshing = refreshing;
  for (const listener of host.listeners) listener();
}
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: useSyncExternalStore(subscribeCatalog, () => host.entries),
    isLoading: false,
    isRefreshing: host.refreshing,
    refresh: host.refresh,
    refetchIfStale: host.refetchIfStale,
  }),
}));
vi.mock("@/runtime/host-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-runtime")>()),
  useHostRuntimeClient: (id: string) => (id ? host.client : null),
  useHostRuntimeIsConnected: (id: string) => Boolean(id && host.client),
}));
vi.mock("@/attachments/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/attachments/service")>()),
  garbageCollectAttachments: vi.fn(async () => undefined),
}));
vi.mock("@/plugins/composer-items", () => ({
  usePluginComposerItemCount: () => 0,
  PluginComposerItems: () => null,
}));
vi.mock("@/command-center/agent-control-registration", () => ({
  useAgentControlCommandCenterActions: () => undefined,
}));
vi.mock("@/agent-profiles", () => ({
  useAgentProfilePicker: () => null,
  useAgentProfileEditor: () => ({ element: null }),
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children: ReactNode }) => children,
  TooltipContent: () => null,
}));

// Replace only the floating surface. The actual picker builds its rows, handles
// provider and model changes, and closes through CombinedModelSelector.
interface Choice {
  id: string;
  label: string;
}
interface PopupProps {
  open: boolean;
  children?: ReactNode;
  options: Choice[];
  value: string;
  onSelect: (id: string) => void;
  onOpenChange: (open: boolean) => void;
}
function PopupChoice({ choice, popup }: { choice: Choice; popup: PopupProps }) {
  const handleChoice = useCallback(() => {
    popup.onSelect(choice.id);
    popup.onOpenChange(false);
  }, [choice.id, popup]);
  return (
    <button type="button" aria-pressed={choice.id === popup.value} onClick={handleChoice}>
      {choice.label}
    </button>
  );
}
vi.mock("@/components/ui/combobox", () => ({
  Combobox: (props: PopupProps) =>
    props.open ? (
      <div role="dialog">
        {props.children ??
          props.options.map((choice) => (
            <PopupChoice key={choice.id} choice={choice} popup={props} />
          ))}
      </div>
    ) : null,
}));
interface SheetProps {
  visible: boolean;
  children: ReactNode;
  testID: string;
  onClose: () => void;
  footer?: ReactNode;
}
vi.mock("@/components/adaptive-modal-sheet", () => ({
  InlineHeaderView: () => null,
  AdaptiveModalSheet: ({ visible, children, testID, onClose, footer }: SheetProps) =>
    visible ? (
      <div role="dialog" data-testid={testID}>
        <button type="button" onClick={onClose}>
          Close
        </button>
        {children}
        {footer}
      </div>
    ) : null,
}));

const serverId = "wave192-controls";
const agentId = "review";
const modeAction = "paseo/message-input.mode-cycle";
const effortAction = "paseo/message-input.effort-cycle";
const modes: AgentMode[] = [
  { id: "ask", label: "Ask first" },
  { id: "full", label: "Full access", isUnattended: true },
];
const controls: AgentOptionControl[] = [
  { type: "toggle", key: "auto_accept", label: "Auto accept", defaultValue: false },
  {
    type: "select",
    key: "service_tier",
    label: "Speed",
    defaultValue: "normal",
    choices: [
      { value: "normal", label: "Normal" },
      { value: "flex", label: "Flexible" },
    ],
  },
];
const effort = [
  { id: "low", label: "Low" },
  { id: "high", label: "High" },
];
const codex: ProviderSnapshotEntry = {
  provider: "codex",
  label: "Codex",
  enabled: true,
  status: "ready",
  modes,
  defaultModeId: "ask",
  models: [
    {
      id: "basic",
      provider: "codex",
      label: "Basic",
      isDefault: true,
      aliases: ["basic-alias"],
      thinkingOptions: effort,
      defaultThinkingOptionId: "low",
    },
    {
      id: "advanced",
      provider: "codex",
      label: "Advanced",
      thinkingOptions: effort,
      defaultThinkingOptionId: "high",
    },
    { id: "retired", provider: "codex", label: "Retired", isSelectable: false },
  ],
};
const claude: ProviderSnapshotEntry = {
  provider: "claude",
  label: "Claude",
  enabled: true,
  status: "ready",
  modes: [
    { id: "plan", label: "Plan" },
    { id: "edit", label: "Edit" },
  ],
  defaultModeId: "edit",
  models: [
    {
      provider: "claude",
      id: "sonnet",
      label: "Sonnet",
      thinkingOptions: effort,
      defaultThinkingOptionId: "low",
    },
  ],
};
const guard = { expectedProvider: "codex" };
function agent(overrides: Partial<Agent> = {}): Agent {
  const date = new Date("2026-12-01T00:00:00Z");
  return {
    serverId,
    id: agentId,
    provider: "codex",
    status: "idle",
    turn: TURN_LIVENESS_IDLE,
    createdAt: date,
    updatedAt: date,
    lastActivityAt: date,
    lastUserMessageAt: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: "ask",
    availableModes: modes,
    pendingPermissions: [],
    persistence: null,
    title: "Review",
    cwd: "/review",
    model: "configured",
    thinkingOptionId: "default",
    runtimeInfo: {
      provider: "codex",
      model: "basic-alias",
      sessionId: null,
      thinkingOptionId: "low",
    },
    parentAgentId: null,
    labels: {},
    controls,
    options: { service_tier: "normal", auto_accept: false },
    ...overrides,
  };
}
function publish(record: Agent) {
  useSessionStore.getState().setAgents(serverId, new Map([[record.id, record]]));
}
function live() {
  return useSessionStore.getState().sessions[serverId]?.agents.get(agentId);
}
function connect(client: DaemonClient) {
  host.client = client;
  useSessionStore.getState().updateSessionClient(serverId, client);
}
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, gcTime: Infinity } },
});
function composerInput(isFocused: () => boolean): ComposerInput {
  return {
    locked: false,
    isLocked: () => false,
    isLive: () => true,
    revealed: true,
    isRevealed: () => true,
    isFocused,
    focus: async () => undefined,
    textSource: { getSnapshot: () => "", subscribe: () => () => undefined },
    setText: vi.fn(),
    insertText: vi.fn(),
    attachments: [],
    changeAttachments: vi.fn(),
  };
}
function mount({
  compact = false,
  switching = false,
  record = agent(),
  offline = false,
  preferences = {},
}: {
  compact?: boolean;
  switching?: boolean;
  record?: Agent | null;
  offline?: boolean;
  preferences?: FormPreferences;
} = {}) {
  const client = new DaemonClient({
    url: "ws://offline.invalid",
    clientId: serverId,
    reconnect: { enabled: false },
    transportFactory: () => {
      throw new Error("Unexpected transport creation");
    },
  });
  const model = vi.spyOn(client, "setAgentModel").mockResolvedValue(undefined);
  const mode = vi.spyOn(client, "setAgentMode").mockResolvedValue(null);
  const thinking = vi.spyOn(client, "setAgentThinkingOption").mockResolvedValue(null);
  const option = vi.spyOn(client, "setAgentOptions").mockResolvedValue(null);
  const draftControls = vi.spyOn(client, "listProviderControls").mockResolvedValue({
    provider: "claude",
    controls: [],
    options: {},
    requestId: "draft",
    fetchedAt: "2026-12-28T00:00:00Z",
    error: null,
  });
  const write = vi.fn<(next: FormPreferences) => Promise<void>>().mockResolvedValue(undefined);
  const service = new CreateAgentPreferencesService({ read: async () => preferences, write });
  vi.spyOn(createAgentPreferencesService, "load").mockImplementation(() => service.load());
  vi.spyOn(createAgentPreferencesService, "update").mockImplementation((update) =>
    service.update(update),
  );
  queryClient.setQueryData(["form-preferences"], preferences);
  host.client = offline ? null : client;
  const store = useSessionStore.getState();
  store.initializeSession(serverId, host.client);
  store.updateSessionServerInfo(serverId, {
    serverId,
    hostname: "Fixture",
    version: "1",
    features: { providerSwitching: switching },
  });
  if (record) publish(record);
  const scopes = createActionScopeStore();
  const actions = createActionRegistry({ scopes });
  const keybindings = createKeybindingRegistry({ actions, scopes });
  const close = vi.fn();
  const isFocused = vi.fn(() => true);
  const input = composerInput(isFocused);
  const tree = (showToolbar: boolean) => (
    <ActionRegistryProvider actions={actions} scopes={scopes}>
      <KeybindingRegistryProvider keybindings={keybindings}>
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <ComposerKeyboardScopeProvider
              isPaneFocused
              isActiveComposer
              isCommandCenterTarget={false}
            >
              <ComposerInputProvider value={input}>
                <AgentControls
                  serverId={serverId}
                  agentId={agentId}
                  showToolbar={showToolbar}
                  isCompactLayout={compact}
                  onDropdownClose={close}
                />
              </ComposerInputProvider>
            </ComposerKeyboardScopeProvider>
          </ToastProvider>
        </QueryClientProvider>
      </KeybindingRegistryProvider>
    </ActionRegistryProvider>
  );
  const view = render(tree(true));
  return {
    client,
    model,
    mode,
    thinking,
    option,
    actions,
    write,
    close,
    isFocused,
    draftControls,
    unmount: view.unmount,
    show: (visible: boolean) => view.rerender(tree(visible)),
  };
}
function click(id: string) {
  fireEvent.click(screen.getByTestId(id));
}
function select(trigger: string, label: string) {
  click(trigger);
  choose(label);
}
function choose(label: string) {
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: label }));
}
const modelTrigger = "combined-model-selector";
const thinkingTrigger = "agent-thinking-selector";
const speed = "agent-feature-service_tier";
const autoAccept = "agent-feature-auto_accept";

beforeEach(() => {
  host.entries = [codex, claude];
  host.refreshing = false;
  host.refresh.mockReset().mockResolvedValue(undefined);
  host.refetchIfStale.mockReset();
});
afterEach(() => {
  cleanup();
  clearLiveAgentMutationsForServer(serverId);
  clearStagedProviderSwitch(serverId, agentId);
  useSessionStore.getState().clearSession(serverId);
  host.client = null;
  queryClient.clear();
  vi.restoreAllMocks();
});

describe("live agent controls", () => {
  it("resolves the runtime alias before the configured model, rolls back a rejected switch and remembers only the successful retry", async () => {
    const { model, write, close } = mount();
    expect(screen.getByTestId(modelTrigger).textContent).toBe("Basic");
    expect(screen.getByTestId(thinkingTrigger).textContent).toBe("Low");
    const first = Promise.withResolvers<void>();
    model.mockReturnValueOnce(first.promise);
    click(modelTrigger);
    expect(host.refetchIfStale).toHaveBeenCalledExactlyOnceWith("codex", { fixedProvider: true });
    expect(screen.queryByText("Sonnet")).toBeNull();
    expect(screen.queryByText("Retired")).toBeNull();
    click("model-row-codex-advanced");
    expect(screen.queryByTestId("model-picker")).toBeNull();
    expect(screen.getByTestId(modelTrigger).textContent).toBe("Advanced");
    expect(write).not.toHaveBeenCalled();
    await act(async () => {
      first.reject(new Error("Model quota exhausted"));
    });
    expect(screen.getByRole("alert").textContent).toBe("Model quota exhausted");
    expect(screen.getByTestId(modelTrigger).textContent).toBe("Basic");
    expect(write).not.toHaveBeenCalled();
    click(modelTrigger);
    await act(async () => {
      click("model-row-codex-advanced");
    });
    expect(model.mock.calls).toEqual([
      [agentId, "advanced", guard],
      [agentId, "advanced", guard],
    ]);
    expect(close).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledExactlyOnceWith({
      provider: "codex",
      providerPreferences: { codex: { model: "advanced" } },
    });
    expect(screen.getByTestId(modelTrigger).textContent).toBe("Advanced");
  });
  it("releases the permission shortcut while disconnected and recovers a refused unattended mode via the keyboard", async () => {
    const { client, mode, actions, write, unmount } = mount({ offline: true });
    for (const id of [modelTrigger, "mode-control", thinkingTrigger, autoAccept, speed]) {
      expect(screen.getByTestId(id).getAttribute("aria-disabled")).toBe("true");
      click(id);
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(actions.dispatch(modeAction)).toBe(false);
    expect(mode).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    act(() => connect(client));
    const pending = Promise.withResolvers<AgentProviderNotice | null>();
    mode
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ type: "warning", message: "Full access for this session" });
    select("mode-control", "Full access");
    expect(screen.getByTestId("mode-control").textContent).toBe("Full access");
    await act(async () => {
      pending.reject(new Error("Administrator approval required"));
    });
    expect(screen.getByRole("alert").textContent).toBe("Administrator approval required");
    expect(screen.getByTestId("mode-control").textContent).toBe("Ask first");
    await act(async () => {
      expect(actions.dispatch(modeAction)).toBe(true);
    });
    expect(screen.getByRole("alert").textContent).toBe("Full access for this session");
    expect(screen.getByTestId("mode-control").textContent).toBe("Full access");
    expect(mode.mock.calls).toEqual([
      [agentId, "full", guard],
      [agentId, "full", guard],
    ]);
    expect(write).toHaveBeenLastCalledWith({
      provider: "codex",
      providerPreferences: { codex: { mode: "full" } },
    });
    unmount();
    expect(actions.dispatch(modeAction)).toBe(false);
  });
  it("keeps the last accepted speed after failure, retries it and toggles an independent option without dropping the selection", async () => {
    const { option, write } = mount();
    option
      .mockRejectedValueOnce(new Error("Tier unavailable"))
      .mockResolvedValueOnce({ type: "info", message: "Flexible tier enabled" });
    click(speed);
    await act(async () => {
      choose("Flexible");
    });
    expect(screen.getByRole("alert").textContent).toBe("Tier unavailable");
    expect(screen.getByTestId(speed).textContent).toBe("Normal");
    click(speed);
    await act(async () => {
      choose("Flexible");
    });
    expect(screen.getByRole("alert").textContent).toBe("Flexible tier enabled");
    expect(screen.getByTestId(speed).textContent).toBe("Flexible");
    await act(async () => {
      click(autoAccept);
    });
    expect(live()?.options).toEqual({ auto_accept: true, service_tier: "flex" });
    expect(screen.getByTestId(autoAccept).getAttribute("aria-label")).toBe("Auto accept: On");
    expect(option.mock.calls).toEqual([
      [agentId, { service_tier: "flex" }, guard],
      [agentId, { service_tier: "flex" }, guard],
      [agentId, { auto_accept: true }, guard],
    ]);
    expect(write).toHaveBeenLastCalledWith({
      provider: "codex",
      providerPreferences: { codex: { options: { service_tier: "flex", auto_accept: true } } },
    });
  });
  it("cycles effort only for the focused input, reports the failed write and retries against the resolved model", async () => {
    const { thinking, actions, isFocused, write } = mount();
    isFocused.mockReturnValue(false);
    expect(actions.dispatch(effortAction)).toBe(false);
    expect(thinking).not.toHaveBeenCalled();
    isFocused.mockReturnValue(true);
    thinking.mockRejectedValueOnce(new Error("Effort not permitted"));
    await act(async () => {
      expect(actions.dispatch(effortAction)).toBe(true);
    });
    expect(screen.getByRole("alert").textContent).toBe("Effort not permitted");
    expect(screen.getByTestId(thinkingTrigger).textContent).toBe("Low");
    click(thinkingTrigger);
    await act(async () => {
      choose("High");
    });
    expect(screen.getByTestId(thinkingTrigger).textContent).toBe("High");
    expect(thinking.mock.calls).toEqual([
      [agentId, "high", guard],
      [agentId, "high", guard],
    ]);
    expect(write).toHaveBeenLastCalledWith({
      provider: "codex",
      providerPreferences: { codex: { model: "basic", thinkingByModel: { basic: "high" } } },
    });
  });

  it("retains an unavailable active provider, offers a targeted retry and restores model choices without reopening the picker", async () => {
    const missing: ProviderSnapshotEntry = {
      provider: "codex",
      label: "Codex",
      enabled: true,
      status: "unavailable",
      error: "Adapter missing on host",
    };
    host.entries = [missing];
    const { model } = mount();
    expect(screen.getByTestId(modelTrigger).textContent).toBe("Error");
    click(modelTrigger);
    expect(screen.getByTestId("model-picker").textContent).toContain("Adapter missing on host");
    const refresh = Promise.withResolvers<void>();
    host.refresh.mockReturnValueOnce(refresh.promise);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(host.refresh).toHaveBeenCalledExactlyOnceWith(["codex"]);
    act(() => publishCatalog([missing], true));
    const retrying = screen.getByRole("button", { name: "Retrying..." });
    fireEvent.click(retrying);
    expect(host.refresh).toHaveBeenCalledTimes(1);
    act(() =>
      publishCatalog(
        [{ provider: "codex", label: "Codex", enabled: true, status: "loading" }],
        true,
      ),
    );
    expect(screen.getByTestId(modelTrigger).textContent).toBe("Loading...");
    expect(screen.getByTestId("model-picker").textContent).toContain("Loading");
    await act(async () => {
      refresh.resolve();
      publishCatalog([codex]);
    });
    expect(screen.queryByText("Adapter missing on host")).toBeNull();
    expect(screen.getByTestId(modelTrigger).textContent).toBe("Basic");
    await act(async () => {
      click("model-row-codex-advanced");
    });
    expect(model).toHaveBeenCalledExactlyOnceWith(agentId, "advanced", guard);
    expect(screen.getByTestId(modelTrigger).textContent).toBe("Advanced");
  });

  it("stages a different provider with its own settings, excludes restricted providers and discards the draft on return to the live model", async () => {
    host.entries = [
      codex,
      claude,
      { provider: "pi", label: "Pi", status: "unavailable", enabled: true },
      { provider: "opencode", label: "OpenCode", status: "ready", enabled: false },
    ];
    const { model, mode, thinking, write, draftControls } = mount({
      switching: true,
      record: agent({
        runtimeInfo: {
          provider: "codex",
          sessionId: null,
          model: "basic",
          thinkingOptionId: "low",
        },
      }),
      preferences: {
        providerPreferences: { claude: { mode: "plan", thinkingByModel: { sonnet: "high" } } },
      },
    });
    click(modelTrigger);
    expect(host.refetchIfStale).toHaveBeenCalledExactlyOnceWith(undefined, {
      fixedProvider: false,
    });
    expect(screen.queryByTestId("model-provider-pi")).toBeNull();
    expect(screen.queryByTestId("model-provider-opencode")).toBeNull();
    click("model-provider-claude");
    click("model-row-claude-sonnet");
    expect(screen.getByTestId(modelTrigger).textContent).toBe("Sonnet");
    expect(screen.getByTestId("mode-control").textContent).toBe("Plan");
    expect(screen.getByTestId(thinkingTrigger).textContent).toBe("High");
    expect(screen.queryByTestId(autoAccept)).toBeNull();
    expect(draftControls).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "claude", cwd: "/review", modeId: "plan" }),
    );
    select("mode-control", "Edit");
    select(thinkingTrigger, "Low");
    expect(captureStagedProviderSwitch(serverId, agentId)?.snapshot).toEqual({
      provider: "claude",
      model: "sonnet",
      modeId: "edit",
      thinkingOptionId: "low",
      providerOptions: {},
    });
    expect(live()).toMatchObject({ provider: "codex", currentModeId: "ask" });
    click(modelTrigger);
    click("model-provider-codex");
    click("model-row-codex-basic");
    expect(captureStagedProviderSwitch(serverId, agentId)).toBeNull();
    expect(screen.getByTestId("mode-control").textContent).toBe("Ask first");
    expect(screen.getByTestId(modelTrigger).textContent).toBe("Basic");
    expect(screen.getByTestId(speed).textContent).toBe("Normal");
    expect(model).not.toHaveBeenCalled();
    expect(mode).not.toHaveBeenCalled();
    expect(thinking).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("waits for the agent, hides unsupported controls and releases the active shortcuts when the toolbar disappears", () => {
    const { show, actions } = mount({ record: null });
    expect(screen.queryByTestId("agent-controls-toolbar")).toBeNull();
    act(() =>
      publish(
        agent({
          availableModes: [],
          controls: [],
          runtimeInfo: undefined,
          model: "manual",
          thinkingOptionId: null,
        }),
      ),
    );
    expect(screen.getByTestId(modelTrigger).textContent).toBe("manual");
    expect(screen.queryByTestId("mode-control")).toBeNull();
    expect(screen.queryByTestId(thinkingTrigger)).toBeNull();
    expect(screen.queryByTestId(speed)).toBeNull();
    expect(actions.canDispatch(modeAction)).toBe(false);
    act(() => publish(agent()));
    expect(actions.canDispatch(modeAction)).toBe(true);
    expect(actions.canDispatch(effortAction)).toBe(true);
    show(false);
    expect(screen.queryByTestId("agent-controls-toolbar")).toBeNull();
    expect(actions.dispatch(modeAction)).toBe(false);
    expect(actions.dispatch(effortAction)).toBe(false);
    show(true);
    expect(screen.getByTestId(modelTrigger).textContent).toBe("Basic");
    expect(actions.canDispatch(modeAction)).toBe(true);
  });

  it("edits permissions inside the compact drawer, picks a model and returns to the same settings sheet", async () => {
    const { model, mode, close } = mount({ compact: true });
    expect(screen.queryByTestId("mode-control")).toBeNull();
    click(modelTrigger);
    expect(screen.getByTestId("mode-option-ask").getAttribute("aria-checked")).toBe("true");
    await act(async () => {
      click("mode-option-full");
    });
    expect(screen.getByTestId("mode-option-full").getAttribute("aria-checked")).toBe("true");
    expect(mode).toHaveBeenCalledExactlyOnceWith(agentId, "full", guard);
    fireEvent.click(
      within(screen.getByTestId("agent-controls-model")).getByRole("button", {
        name: "Select model (Basic)",
      }),
    );
    expect(screen.getByTestId("mobile-model-page").textContent).toContain("Advanced");
    await act(async () => {
      click("model-row-codex-advanced");
    });
    expect(model).toHaveBeenCalledExactlyOnceWith(agentId, "advanced", guard);
    expect(screen.getByTestId("agent-controls-model").textContent).toContain("Advanced");
    expect(screen.getByTestId("mode-option-full").getAttribute("aria-checked")).toBe("true");
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("agent-controls-model-sheet")).toBeNull();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
