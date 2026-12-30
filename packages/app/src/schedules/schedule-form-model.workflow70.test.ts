import type { AgentModelDefinition, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { describe, expect, it } from "vitest";
import { buildProjectOptionId, type ScheduleProjectTarget } from "./schedule-project-targets";
import { openScheduleForm, type ScheduleFormSnapshot } from "./schedule-form-model";

const HOSTS = [
  { serverId: "host-a", label: "Host A", supportsWorkspaceMultiplicity: true },
  { serverId: "host-b", label: "Host B", supportsWorkspaceMultiplicity: true },
] as const;

const PROJECT_TARGETS: ScheduleProjectTarget[] = [
  {
    optionId: buildProjectOptionId("host-a", "project-a"),
    serverId: "host-a",
    serverName: "Host A",
    projectViewKey: "project-a",
    projectName: "Project A",
    cwd: "/repo/a",
    isGit: true,
  },
  {
    optionId: buildProjectOptionId("host-b", "project-b"),
    serverId: "host-b",
    serverName: "Host B",
    projectViewKey: "project-b",
    projectName: "Project B",
    cwd: "/repo/b",
    isGit: true,
  },
];

const HOST_A_MODELS: AgentModelDefinition[] = [
  { provider: "mock", id: "model-a", label: "Model A", isDefault: true },
];

const HOST_B_MODELS: AgentModelDefinition[] = [
  { provider: "mock", id: "model-b", label: "Model B", isDefault: true },
];

function providerSnapshot(models: AgentModelDefinition[]): { entries: ProviderSnapshotEntry[] } {
  return {
    entries: [
      {
        provider: "mock",
        label: "Mock",
        status: "ready",
        enabled: true,
        fetchedAt: "2026-12-28T00:00:00.000Z",
        models,
        modes: [{ id: "default", label: "Default" }],
        defaultModeId: "default",
      },
    ],
  };
}

function open(snapshot: Omit<ScheduleFormSnapshot, "hosts">) {
  return openScheduleForm({ ...snapshot, hosts: HOSTS });
}

describe("schedule form model workflow70 recovery", () => {
  it("ignores a stale provider snapshot after a project switch and recovers from the current host snapshot", () => {
    const form = open({
      mode: "create",
      defaults: { serverId: "host-a", projectTargets: PROJECT_TARGETS, preferences: {} },
    });
    const projectA = buildProjectOptionId("host-a", "project-a");
    const projectB = buildProjectOptionId("host-b", "project-b");

    form.setPrompt("Run the selected project");
    form.setProject(projectA, { label: "Project A" });
    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));
    form.setModel("mock", "model-a");

    expect(form.getState()).toMatchObject({
      selectedServerId: "host-a",
      workingDir: "/repo/a",
      selectedProvider: "mock",
      selectedModel: "model-a",
      canSubmit: true,
    });

    form.setProject(projectB, { label: "Project B" });
    const waitingForHostB = form.getState();

    expect(waitingForHostB).toMatchObject({
      selectedServerId: "host-b",
      workingDir: "/repo/b",
      selectedProjectOptionId: projectB,
      selectedProvider: null,
      selectedModel: "",
      modelSelectorProviders: [],
      providerResolutionByServerId: { "host-a": "complete", "host-b": "pending" },
      providerSnapshotRequest: { serverId: "host-b", cwd: "/repo/b" },
      canSubmit: false,
    });

    form.applyProviderSnapshot("host-a", providerSnapshot(HOST_A_MODELS));

    expect(form.getState()).toEqual(waitingForHostB);

    form.applyProviderSnapshot("host-b", providerSnapshot(HOST_B_MODELS));

    expect(form.getState()).toMatchObject({
      selectedServerId: "host-b",
      workingDir: "/repo/b",
      selectedProjectOptionId: projectB,
      selectedProvider: null,
      selectedModel: "",
      providerResolutionByServerId: { "host-a": "complete", "host-b": "complete" },
      providerSnapshotRequest: null,
      canSubmit: false,
    });
    expect(form.getState().modelSelectorProviders.map((provider) => provider.id)).toEqual(["mock"]);
    expect(form.getState().modelSelectorProviders[0]?.modelSelection).toEqual({
      kind: "models",
      rows: [expect.objectContaining({ modelId: "model-b", modelLabel: "Model B" })],
    });

    form.setModel("mock", "model-b");

    expect(form.getState()).toMatchObject({
      prompt: "Run the selected project",
      selectedServerId: "host-b",
      workingDir: "/repo/b",
      selectedProjectOptionId: projectB,
      selectedProvider: "mock",
      selectedModel: "model-b",
      selectedMode: "default",
      canSubmit: true,
      providerSnapshotRequest: null,
    });
  });
});
