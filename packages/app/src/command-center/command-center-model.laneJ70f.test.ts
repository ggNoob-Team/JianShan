import { describe, expect, it, vi } from "vitest";
import type { AgentFeature, AgentMode, AgentSelectOption } from "@getpaseo/protocol/agent-types";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";
import { buildAgentControlContributions } from "./agent-control-contributions";
import {
  buildContributionSections,
  scoreSearchFields,
  joinSubtitleParts,
  moveActiveResultId,
  preserveActiveResultId,
  projectCommandCenterRows,
  type CommandCenterContributionResult,
  type CommandCenterWorkspaceResult,
} from "./results";
import { createWorkspaceRanker } from "./workspace-search";
import { describeWorkspaceFilePath } from "./workspace-file-search-model";
import { getCommandCenterListMetrics } from "./list-metrics";
import type { CommandCenterIcon } from "./contributions";

function workspace(
  id: string,
  title: string,
  activityAt: string,
  changeRequestNumber: number | null = null,
): CommandCenterWorkspaceResult {
  return {
    kind: "workspace",
    id: `workspace:${id}`,
    title,
    subtitle: "Payments · main",
    serverId: "host",
    workspaceId: id,
    project: { viewKey: `project:${id}`, name: "Payments", iconDataUri: null },
    changeRequestNumber,
    activityAt: new Date(activityAt),
    agents: [],
    matchedAgent: null,
    archived: false,
    background: false,
    run: vi.fn(),
    openAgent: vi.fn(),
  };
}

const icon: CommandCenterIcon = () => null;

const labels = {
  section: "Agent",
  switchModel: "Switch model",
  modelPlaceholder: "Choose model",
  applyProfile: "Apply profile",
  profilePlaceholder: "Choose profile",
  profile: "Profile",
  profileKeywords: "profile",
  model: "Model",
  thinking: "Thinking",
  mode: "Mode",
  planMode: "Plan mode",
  fast: "Fast mode",
  on: "On",
  off: "Off",
  modelKeywords: "model",
  thinkingKeywords: "thinking",
  modeKeywords: "mode",
  planKeywords: "plan",
  fastKeywords: "fast",
};

const modelProviders: readonly ProviderSelectorProvider[] = [
  {
    id: "codex",
    label: "Codex",
    modelSelection: {
      kind: "models",
      rows: [
        {
          favoriteKey: "codex:gpt-5",
          provider: "codex",
          providerLabel: "Codex",
          modelId: "gpt-5",
          modelLabel: "GPT-5",
        },
        {
          favoriteKey: "codex:gpt-5-mini",
          provider: "codex",
          providerLabel: "Codex",
          modelId: "gpt-5-mini",
          modelLabel: "GPT-5 mini",
        },
      ],
    },
  },
];

const thinkingOptions: readonly AgentSelectOption[] = [
  { id: "low", label: "Low" },
  { id: "high", label: "High" },
];

const modes: readonly AgentMode[] = [
  { id: "default", label: "Default" },
  { id: "plan", label: "Plan", colorTier: "planning" },
];

const features: readonly AgentFeature[] = [
  { id: "plan_mode", type: "toggle", label: "Plan mode", value: false },
  { id: "fast_mode", type: "toggle", label: "Fast mode", value: true },
];

describe("command center result model", () => {
  it("handles visible search, change-request syntax, recency, and file path presentation", () => {
    const newest = workspace("new", "Release notes", "2026-12-28T12:00:00Z");
    const pullRequest = workspace("pr", "Checkout", "2026-12-20T12:00:00Z", 42);
    const older = workspace("old", "Checkout legacy", "2026-12-01T12:00:00Z", 7);

    const rankWorkspaces = createWorkspaceRanker();
    expect(rankWorkspaces({ workspaces: [older, pullRequest, newest], query: "PR #42" })).toEqual([
      pullRequest,
    ]);
    expect(rankWorkspaces({ workspaces: [older, pullRequest, newest], query: "release" })).toEqual([
      newest,
    ]);
    expect(
      rankWorkspaces({ workspaces: [older, pullRequest, newest], query: "" }).map(
        (item) => item.id,
      ),
    ).toEqual([newest.id, pullRequest.id, older.id]);
    expect(describeWorkspaceFilePath("src\\features\\command-center.tsx")).toEqual({
      path: "src/features/command-center.tsx",
      name: "command-center.tsx",
      directory: "src/features",
    });
  });

  it("keeps visible matches ahead of hidden keywords and projects keyboard navigation rows", () => {
    const visible = {
      id: "visible",
      activityAt: new Date("2026-12-20"),
      title: "Automation settings",
      subtitle: "Visible label",
    };
    const hidden = {
      id: "hidden",
      activityAt: new Date("2026-12-28"),
      title: "Schedules",
      subtitle: "Recurring jobs",
    };
    const visibleScore = scoreSearchFields("automation", {
      visible: [visible.title, visible.subtitle],
      hidden: [],
    });
    const hiddenScore = scoreSearchFields("automation", {
      visible: [hidden.title, hidden.subtitle],
      hidden: ["automation"],
    });
    expect(visibleScore?.fieldRank).toBe(0);
    expect(hiddenScore?.fieldRank).toBe(1);

    const contribution: CommandCenterContributionResult = {
      kind: "contribution",
      id: "action:open",
      contribution: {
        id: "action:open",
        group: "actions",
        groupRank: 0,
        rank: 0,
        keywords: ["open"],
        visibility: "always",
        run: vi.fn(),
        presentation: { kind: "action", title: "Open project", sectionTitle: "Actions" },
      },
      run: vi.fn(),
    };
    const sections = buildContributionSections([contribution.contribution], "");
    const projection = projectCommandCenterRows(sections, getCommandCenterListMetrics(14, false));

    expect(projection.selectableResults.map((result) => result.id)).toEqual(["action:open"]);
    expect(projection.selectableResults[0]?.kind).toBe("contribution");
    expect(projection.rows.map((row) => row.kind)).toEqual(["section", "result"]);
    expect(preserveActiveResultId("missing", projection.selectableResults)).toBe("action:open");
    expect(moveActiveResultId("action:open", projection.selectableResults, "next")).toBe(
      "action:open",
    );
    expect(joinSubtitleParts(["host", null, "", "branch"])).toBe("host · branch");
  });
});

describe("agent control contribution choices", () => {
  it("exposes real model, thinking, mode, and toggle choices with selected state and callbacks", () => {
    const selected = {
      model: vi.fn(),
      thinking: vi.fn(),
      mode: vi.fn(),
      feature: vi.fn(),
    };
    const source = {
      serverId: "host-a",
      ownerKey: "agent-a",
      provider: "codex",
      labels,
      icons: {
        model: icon,
        profiles: icon,
        profile: () => icon,
        provider: () => icon,
        thinking: icon,
        planMode: icon,
        mode: () => icon,
        control: () => icon,
      },
      models: {
        providers: modelProviders,
        selectedProvider: "codex",
        selectedModelId: "gpt-5",
        select: selected.model,
      },
      thinking: { options: thinkingOptions, selectedId: "high", select: selected.thinking },
      modes: {
        options: modes,
        selectedId: "default",
        defaultModeId: "default",
        select: selected.mode,
      },
      features: { list: features, set: selected.feature },
      optionControls: {
        controls: [],
        options: {},
        onSetOption: vi.fn(),
      },
    };

    const contributions = buildAgentControlContributions(source);
    const choices = contributions.map((entry) => entry.presentation);
    const titles = choices.flatMap((presentation) =>
      presentation.kind === "choice" ? [presentation.path.join("/")] : [],
    );

    expect(titles).toEqual([
      "Thinking/Low",
      "Thinking/High",
      "Mode/Default",
      "Plan mode/On",
      "Plan mode/Off",
    ]);
    expect(contributions.find((entry) => entry.id.endsWith(":high"))?.presentation).toMatchObject({
      kind: "choice",
      selected: true,
      testId: "command-center-thinking-host-a:agent-a:high",
    });

    for (const contribution of contributions) {
      if (contribution.presentation.kind === "choice" && contribution.run) contribution.run();
    }
    expect(selected.thinking).toHaveBeenCalledWith("low");
    expect(selected.mode).toHaveBeenCalledWith("plan");
  });
});
