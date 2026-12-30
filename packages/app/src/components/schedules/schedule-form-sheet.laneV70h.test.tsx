/** @vitest-environment jsdom */

import React, { useCallback, useEffect, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ScheduleFormModel, ScheduleFormState } from "@/schedules/schedule-form-model";
import { ScheduleFormSheet } from "./schedule-form-sheet";

const runtime = vi.hoisted(() => ({
  model: null as ScheduleFormModel | null,
  createSchedule: vi.fn(),
  updateSchedule: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-native", () => ({
  Text: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("lucide-react-native", () => ({
  Brain: () => null,
  Folder: () => null,
  GitBranch: () => null,
}));
vi.mock("zustand/traditional", () => ({
  useStoreWithEqualityFn: (_store: unknown, selector: (state: unknown) => unknown) =>
    selector({ sessions: {} }),
}));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: { getState: () => ({ sessions: {} }) },
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/utils/device-timezone", () => ({ getDeviceTimeZone: () => "UTC" }));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: [] }) }));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "host-a", label: "Host A" }],
}));
vi.mock("@/hooks/use-form-preferences", () => ({
  useFormPreferences: () => ({ preferences: {}, updatePreferences: async () => undefined }),
  mergeProviderPreferences: (input: unknown) => input,
}));
vi.mock("@/hooks/use-aggregated-agents", () => ({ useAggregatedAgents: () => ({ agents: [] }) }));
vi.mock("@/hooks/use-schedule-mutations", () => ({
  useScheduleMutations: () => ({
    createSchedule: runtime.createSchedule,
    updateSchedule: runtime.updateSchedule,
    isCreating: false,
    isUpdating: false,
  }),
}));
vi.mock("@/schedules/use-schedule-form-model", () => ({
  useScheduleFormModel: () => runtime.model,
}));
vi.mock("@/schedules/use-schedule-form-provider-snapshot", () => ({
  useScheduleFormProviderSnapshot: () => ({
    entries: [],
    isLoading: false,
    isFetching: false,
    isRefreshing: false,
    refetchIfStale: vi.fn(),
    refresh: vi.fn(),
  }),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    footer,
    onDismiss,
    visible,
    testID,
  }: {
    children?: ReactNode;
    footer?: ReactNode;
    onDismiss?: () => void;
    visible: boolean;
    testID?: string;
  }) => {
    useEffect(() => {
      if (!visible) onDismiss?.();
    }, [onDismiss, visible]);
    return visible ? (
      <section data-testid={testID}>
        {children}
        {footer}
      </section>
    ) : null;
  },
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
    disabled,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
    disabled?: boolean;
  }) => (
    <button type="button" data-testid={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/control-geometry", () => ({
  createControlGeometry: () => ({}),
  TOUCH_TARGET: 44,
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  FormTextInput: ({
    initialValue,
    onChangeText,
    testID,
  }: {
    initialValue: string;
    onChangeText?: (value: string) => void;
    testID?: string;
  }) => {
    const handleChange = useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.currentTarget.value),
      [onChangeText],
    );
    return <input data-testid={testID} defaultValue={initialValue} onChange={handleChange} />;
  },
}));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));
vi.mock("@/components/ui/combobox", () => ({ ComboboxItem: () => null }));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: () => null,
  SelectFieldTrigger: () => null,
}));
vi.mock("@/components/combined-model-selector", () => ({ CombinedModelSelector: () => null }));
vi.mock("@/components/hosts/host-picker", () => ({ HostStatusDotSlot: () => null }));
vi.mock("@/hosts/host-icon-glyph", () => ({ HostIconGlyph: () => null }));
vi.mock("@/hosts/host-status-icon", () => ({ HostStatusIcon: () => null }));
vi.mock("@/components/provider-icons", () => ({ useProviderIcon: () => () => null }));
vi.mock("@/components/schedules/cadence-editor", () => ({ CadenceEditor: () => null }));
vi.mock("@/agent-controls/labels", () => ({ formatThinkingOptionLabel: () => "Thinking" }));
vi.mock("@/utils/schedule-format", () => ({ validateCron: () => null }));

function createModel(): ScheduleFormModel {
  const listeners = new Set<() => void>();
  let state: ScheduleFormState = {
    mode: "create",
    targetKind: "new-agent",
    name: "Nightly",
    prompt: "Review queue",
    maxRuns: "",
    cadence: { type: "cron", expression: "0 9 * * *", timezone: "UTC" },
    submitCadence: { type: "cron", expression: "0 9 * * *", timezone: "UTC" },
    hosts: [{ serverId: "host-a", label: "Host A" }],
    projectOptions: [],
    selectedServerId: "host-a",
    selectedProvider: "codex",
    selectedModel: "",
    selectedMode: "",
    selectedThinkingOptionId: "",
    workingDir: "/repo",
    projectDisplay: null,
    selectedProjectOptionId: "",
    selectedModelDisplay: null,
    selectedModeDisplay: { label: "Default" },
    selectedThinkingDisplay: null,
    modelSelectorProviders: [],
    modeOptions: [],
    availableThinkingOptions: [],
    archiveOnFinish: true,
    isolation: "local",
    effectiveIsolation: "local",
    submitArchiveOnFinish: undefined,
    submitIsolation: undefined,
    canUseWorktreeIsolation: false,
    providerResolutionByServerId: { "host-a": "complete" },
    providerSnapshotRequest: null,
    disclosure: {
      showProjectField: false,
      showModelField: false,
      showThinkingField: false,
      showModeField: false,
      showIsolationField: false,
      showArchiveOnFinishField: false,
    },
    canSubmit: true,
    submitError: null,
  };
  const model: ScheduleFormModel = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: () => undefined,
    applyHosts: () => undefined,
    applyProjectTargets: () => undefined,
    applyPreferences: () => undefined,
    applyProviderSnapshot: () => undefined,
    setHost: () => undefined,
    setProject: () => undefined,
    setModel: () => undefined,
    setThinking: () => undefined,
    setSessionMode: () => undefined,
    setName: (value) => {
      state = { ...state, name: value };
      listeners.forEach((listener) => listener());
    },
    setPrompt: (value) => {
      state = { ...state, prompt: value };
      listeners.forEach((listener) => listener());
    },
    setMaxRuns: () => undefined,
    setCadence: () => undefined,
    setIsolation: () => undefined,
    setArchiveOnFinish: () => undefined,
    setSubmitError: (value) => {
      state = { ...state, submitError: value };
      listeners.forEach((listener) => listener());
    },
  };
  return model;
}

describe("ScheduleFormSheet lane V70h", () => {
  it("keeps submit failure visible and retries creation with the same trimmed payload", async () => {
    runtime.model = createModel();
    runtime.createSchedule.mockReset();
    runtime.createSchedule
      .mockRejectedValueOnce(new Error("schedule host rejected create"))
      .mockResolvedValueOnce(undefined);
    const onClose = vi.fn();
    render(<ScheduleFormSheet visible mode="create" onClose={onClose} />);

    fireEvent.click(screen.getByTestId("schedule-form-submit"));
    await waitFor(() =>
      expect(screen.getByText("schedule host rejected create").textContent).toBe(
        "schedule host rejected create",
      ),
    );
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("schedule-form-submit"));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(runtime.createSchedule).toHaveBeenCalledTimes(2);
    expect(runtime.createSchedule).toHaveBeenLastCalledWith({
      prompt: "Review queue",
      name: "Nightly",
      cadence: { type: "cron", expression: "0 9 * * *", timezone: "UTC" },
      target: { type: "new-agent", config: { provider: "codex", cwd: "/repo", title: "Nightly" } },
    });
  });
});
