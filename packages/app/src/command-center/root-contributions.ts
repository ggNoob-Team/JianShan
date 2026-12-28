import { nextSidebarGroupMode, type SidebarGroupMode } from "@/stores/sidebar-view-store";
import type { CommandCenterContribution, CommandCenterIcon } from "./contributions";
import { COMMAND_CENTER_THEMES_SUBLIST_ID } from "./sublist";

export interface ThemeCommandCenterOption {
  key: string;
  id: string;
  label: string;
  keywords: readonly string[];
  icon?: CommandCenterIcon;
  selected: boolean;
  select(): void;
}

export interface ThemeCommandCenterSource {
  labels: {
    section: string;
    changeTheme: string;
    placeholder: string;
    themeKeyword: string;
    searchKeywords: string;
  };
  icon?: CommandCenterIcon;
  options: readonly ThemeCommandCenterOption[];
}

export function buildThemeSublistContribution(
  source: ThemeCommandCenterSource,
): CommandCenterContribution {
  const activeOption = source.options.find((option) => option.selected);
  const items: CommandCenterContribution[] = source.options.map((option, rank) => ({
    id: `themes:${option.key}`,
    group: "themes",
    groupRank: 0,
    rank,
    keywords: option.keywords,
    visibility: "always",
    run: () => option.select(),
    presentation: {
      kind: "choice",
      path: [option.label],
      icon: option.icon,
      selected: option.selected,
      testId: `command-center-theme-${option.id}`,
    },
  }));

  return {
    id: "change-theme",
    group: "actions",
    groupRank: 0,
    rank: 6.5,
    keywords: [source.labels.themeKeyword, source.labels.searchKeywords],
    visibility: "always",
    presentation: {
      kind: "action",
      title: source.labels.changeTheme,
      value: activeOption?.label,
      sectionTitle: source.labels.section,
      icon: source.icon,
      testId: "command-center-change-theme",
    },
    sublist: {
      kind: "items",
      id: COMMAND_CENTER_THEMES_SUBLIST_ID,
      title: source.labels.changeTheme,
      placeholder: source.labels.placeholder,
      items,
    },
  };
}

export interface GroupingCommandCenterSource {
  groupMode: SidebarGroupMode;
  labels: {
    section: string;
    groupByProject: string;
    groupByStatus: string;
    groupByHost: string;
    noGrouping: string;
  };
  icons: {
    project?: CommandCenterIcon;
    status?: CommandCenterIcon;
    host?: CommandCenterIcon;
    none?: CommandCenterIcon;
  };
  setGroupMode(mode: SidebarGroupMode): void;
}

const TITLES: Record<SidebarGroupMode, keyof GroupingCommandCenterSource["labels"]> = {
  project: "groupByProject",
  status: "groupByStatus",
  host: "groupByHost",
  none: "noGrouping",
};

// One entry that always names the mode you are not in, so it can never read as a no-op. The modes
// cycle rather than toggle: all grouping modes share one row.
export function buildGroupingContribution(
  source: GroupingCommandCenterSource,
): CommandCenterContribution {
  const target = nextSidebarGroupMode(source.groupMode);
  return {
    id: "sidebar-grouping",
    group: "actions",
    groupRank: 0,
    rank: 8,
    keywords: [
      "group",
      "grouping",
      "sort",
      "sidebar",
      "project",
      "status",
      "host",
      "none",
      "ungroup",
    ],
    visibility: "query",
    run: () => source.setGroupMode(target),
    presentation: {
      kind: "action",
      title: source.labels[TITLES[target]],
      sectionTitle: source.labels.section,
      icon: source.icons[target],
    },
  };
}
