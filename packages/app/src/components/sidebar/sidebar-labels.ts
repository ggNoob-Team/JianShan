import type { WorkspaceLabelProjection } from "@/workspace-labels";
import { workspaceLabelKey } from "@getpaseo/protocol/workspace-labels";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { SIDEBAR_UNLABELLED_LABEL_KEY, type SidebarLabelFilter } from "@/stores/sidebar-view-store";

/** A host the sidebar can section by: its identity, plus the name its header shows. */
export interface SidebarGroupHost {
  serverId: string;
  label: string;
}

/** One project's rows inside a host section. */
export interface HostProjectSection {
  projectViewKey: string | null;
  /**
   * Collapse state is host-scoped because the same project can appear under more than one host.
   * The display key stays shared so icons and project identity remain global.
   */
  collapseKey: string;
  label: string;
  rows: SidebarWorkspaceEntry[];
}

/** A host and its ordered project sections. */
export interface HostGroup {
  serverId: string;
  label: string;
  projectSections: HostProjectSection[];
  rows: SidebarWorkspaceEntry[];
}

/**
 * Collapsed-section key for a host group. Namespaced because `collapsedWorkspaceGroupKeys` is one
 * set shared by every grouping mode, and a server id would otherwise be free to collide with a
 * status bucket name.
 */
export function hostWorkspaceGroupKey(serverId: string): string {
  return `host:${serverId}`;
}

/** The host-scoped key for one project section's collapsed state. */
export function hostProjectSectionCollapseKey(
  serverId: string,
  projectViewKey: string | null,
): string {
  if (projectViewKey === null) return `host-no-project:${serverId}`;
  return `host-project:${serverId}:${projectViewKey}`;
}

/**
 * Sections by host: every workspace lands on the machine it lives on, so the same project appears
 * under each host that carries it instead of being merged across hosts the way project mode merges
 * it. The reader's saved host order leads; hosts it has not moved keep the registry order. Hosts
 * that are not in the registry — a session the registry dropped while its workspaces are still
 * listed — keep their rows and fall in after the known hosts unless the reader moved them.
 */
export function buildHostGroups(
  workspaces: readonly SidebarWorkspaceEntry[],
  hosts: readonly SidebarGroupHost[],
  projectNamesByViewKey: Map<string, string>,
  hostOrder: readonly string[] = [],
  projectOrder: readonly string[] = [],
): HostGroup[] {
  const rowsByServerId = new Map<string, SidebarWorkspaceEntry[]>();
  for (const workspace of workspaces) {
    const rows = rowsByServerId.get(workspace.serverId);
    if (rows) {
      rows.push(workspace);
    } else {
      rowsByServerId.set(workspace.serverId, [workspace]);
    }
  }

  const labelByServerId = new Map(hosts.map((host) => [host.serverId, host.label]));
  const preferredRankByServerId = new Map(hostOrder.map((serverId, index) => [serverId, index]));
  const registryRankByServerId = new Map(hosts.map((host, index) => [host.serverId, index]));

  const groups = [...rowsByServerId].map(([serverId, rows]) => {
    const projectSections = buildHostProjectSections(
      rows,
      projectNamesByViewKey,
      serverId,
      projectOrder,
    );
    return {
      serverId,
      label: labelByServerId.get(serverId) ?? serverId,
      projectSections,
      rows: projectSections.flatMap((section) => section.rows),
    };
  });

  return groups.sort((a, b) => {
    const aPreferred = preferredRankByServerId.get(a.serverId);
    const bPreferred = preferredRankByServerId.get(b.serverId);
    if (aPreferred !== undefined && bPreferred !== undefined) return aPreferred - bPreferred;
    if (aPreferred !== undefined) return -1;
    if (bPreferred !== undefined) return 1;
    const aRank = registryRankByServerId.get(a.serverId);
    const bRank = registryRankByServerId.get(b.serverId);
    if (aRank !== undefined && bRank !== undefined) return aRank - bRank;
    if (aRank !== undefined) return -1;
    if (bRank !== undefined) return 1;
    const labelCmp = a.label.localeCompare(b.label);
    return labelCmp !== 0 ? labelCmp : a.serverId.localeCompare(b.serverId);
  });
}

/**
 * Splits one host's rows by project. Splitting the list by machine should not also scatter each
 * project's workspaces, so the structure the user reads in project mode survives the split.
 *
 * Sections follow the same project order as project mode. Projects missing from that order keep
 * their name order after the ordered ones, so new or stale records never disappear.
 */
function buildHostProjectSections(
  rows: readonly SidebarWorkspaceEntry[],
  projectNamesByViewKey: Map<string, string>,
  serverId: string,
  projectOrder: readonly string[],
): HostProjectSection[] {
  const rowsByProjectViewKey = new Map<string | null, SidebarWorkspaceEntry[]>();
  for (const row of rows) {
    const projectRows = rowsByProjectViewKey.get(row.projectViewKey);
    if (projectRows) {
      projectRows.push(row);
    } else {
      rowsByProjectViewKey.set(row.projectViewKey, [row]);
    }
  }

  const projectRankByViewKey = new Map(projectOrder.map((key, index) => [key, index]));
  return [...rowsByProjectViewKey]
    .map(([projectViewKey, projectRows]) => ({
      projectViewKey,
      collapseKey: hostProjectSectionCollapseKey(serverId, projectViewKey),
      label:
        projectViewKey === null
          ? ""
          : (projectNamesByViewKey.get(projectViewKey) ??
            projectRows[0]?.projectName ??
            projectViewKey),
      rows: projectRows.sort(compareHostRows),
    }))
    .sort((a, b) => {
      if (a.projectViewKey === null) return -1;
      if (b.projectViewKey === null) return 1;
      const aRank = projectRankByViewKey.get(a.projectViewKey);
      const bRank = projectRankByViewKey.get(b.projectViewKey);
      if (aRank !== undefined && bRank !== undefined) return aRank - bRank;
      if (aRank !== undefined) return -1;
      if (bRank !== undefined) return 1;
      return a.label.localeCompare(b.label);
    });
}

/** Inside one project the workspace whose state moved most recently leads, then name. */
function compareHostRows(a: SidebarWorkspaceEntry, b: SidebarWorkspaceEntry): number {
  const aTime = a.statusEnteredAt?.getTime() ?? null;
  const bTime = b.statusEnteredAt?.getTime() ?? null;
  if (aTime !== null && bTime !== null) {
    if (aTime !== bTime) return bTime - aTime;
  } else if (aTime !== null) {
    return -1;
  } else if (bTime !== null) {
    return 1;
  }

  const nameCmp = a.name.localeCompare(b.name);
  if (nameCmp !== 0) return nameCmp;
  return a.workspaceKey.localeCompare(b.workspaceKey);
}

/**
 * Applies the Labels page's selection to the sidebar.
 *
 * `Unlabelled` is a row like any other, so it is a key in the same list rather than a boolean
 * beside it; the only thing that makes it special is what the key asks of a workspace.
 * Selecting several labels includes workspaces carrying any of them.
 */
export function filterWorkspacesByLabels(
  input: { workspaces: readonly SidebarWorkspaceEntry[] } & SidebarLabelFilter,
): SidebarWorkspaceEntry[] {
  const { workspaces, labels } = input;
  if (labels.length === 0) return [...workspaces];
  return workspaces.filter((workspace) => {
    // Whitespace-only names normalize away, so `size === 0` is exactly "carries no real label"
    // and the empty key can only ever mean Unlabelled.
    const keys = new Set((workspace.labels ?? []).map(workspaceLabelKey).filter(Boolean));
    const matches = (key: string) =>
      key === SIDEBAR_UNLABELLED_LABEL_KEY ? keys.size === 0 : keys.has(key);
    return labels.some(matches);
  });
}

export function resolveActiveLabelFilter(input: {
  filter: SidebarLabelFilter;
  projection: WorkspaceLabelProjection;
  workspaces: Iterable<SidebarWorkspaceEntry>;
}): SidebarLabelFilter {
  const { filter, projection, workspaces } = input;
  if (filter.labels.length === 0) return filter;
  const known = new Set<string>();
  for (const host of projection.hosts) {
    for (const label of host.labels) known.add(workspaceLabelKey(label.name));
  }
  for (const workspace of workspaces) {
    for (const name of workspace.labels ?? []) known.add(workspaceLabelKey(name));
  }
  const labels = filter.labels.filter(
    (key) => key === SIDEBAR_UNLABELLED_LABEL_KEY || known.has(key),
  );
  if (labels.length === filter.labels.length) return filter;
  return labels.length > 0 ? { labels } : EMPTY_LABEL_FILTER;
}

const EMPTY_LABEL_FILTER: SidebarLabelFilter = { labels: [] };
