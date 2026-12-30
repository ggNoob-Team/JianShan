import { router, usePathname } from "expo-router";
import UsersRound from "lucide-react-native/icons/users-round";
import { useTranslation } from "react-i18next";
import { SidebarHeaderRow } from "@/components/sidebar/sidebar-header-row";
import { useShortcutKeys } from "@/keyboard";
import { useHostRouteServerId } from "@/navigation/host-route-context";
import { canShowHostTeam } from "@/runtime/host-client-identity";
import { useHostClientIdentity } from "@/runtime/use-host-client-identity";
import { useCallback, useMemo, useRef } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { PluginSidebarItem } from "@/plugins/sidebar-items";
import { canCreateWorktreeForProjectKind } from "@/projects/host-projects";
import { selectHostFeature } from "@/runtime/host-features";
import {
  builtinSidebarNavIcon,
  builtinSidebarNavLabelKey,
  builtinSidebarNavShortcutAction,
  type BuiltinSidebarItemId,
  shownSidebarItems,
  useSidebarArrangement,
} from "@/sidebar-nav";
import {
  useActiveWorkspaceSelection,
  useLastWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { useSessionStore } from "@/stores/session-store";
import { selectWorkspace } from "@/stores/session-store-hooks/selectors";
import {
  buildNewWorkspaceRoute,
  buildNotesRoute,
  buildRecentRoute,
  buildSchedulesRoute,
  buildSessionsRoute,
  buildHostTeamRoute,
  buildHostQuickInputRoute,
} from "@/utils/host-routes";

interface SidebarNavRowProps {
  onBeforeNavigate?: () => void;
}

interface SidebarNavRowsProps extends SidebarNavRowProps {
  /** Style for the group wrapper, which the sidebar owns. */
  style?: StyleProp<ViewStyle>;
  nav: ReturnType<typeof useVisibleSidebarNavItems>;
}

export function useVisibleSidebarNavItems(compact = false) {
  const { arrangement } = useSidebarArrangement(compact ? "compact" : "wide");
  const teamServerId = useTeamServerId();
  return useMemo(() => {
    const items = shownSidebarItems(arrangement.shortcuts);
    const plugins = "header" in arrangement ? shownSidebarItems(arrangement.header) : [];
    return {
      items,
      plugins,
      teamServerId,
      visible: !!teamServerId || items.length + plugins.length > 0,
    };
  }, [arrangement, teamServerId]);
}

export function SidebarNavRows({ style, onBeforeNavigate, nav }: SidebarNavRowsProps) {
  const { items, plugins, teamServerId, visible } = nav;
  const groupRef = useRef<View | null>(null);
  if (!visible) return null;
  return (
    <View ref={groupRef} collapsable={false} style={style}>
      {items.map(({ id }) => (
        <SidebarShortcutRow key={id} id={id} onBeforeNavigate={onBeforeNavigate} />
      ))}
      {teamServerId ? (
        <SidebarTeamRow serverId={teamServerId} onBeforeNavigate={onBeforeNavigate} />
      ) : null}
      {plugins.map((item) => (
        <PluginSidebarItem
          key={item.key}
          group={item.group}
          section="header"
          fallbackAnchorRef={groupRef}
          onBeforeNavigate={onBeforeNavigate}
        />
      ))}
    </View>
  );
}

type ShortcutId = BuiltinSidebarItemId<"header">;

const SHORTCUT_ROUTES = {
  history: { route: buildSessionsRoute(), testID: "sidebar-sessions" },
  schedules: { route: buildSchedulesRoute(), testID: "sidebar-shortcut-schedules" },
  recent: { route: buildRecentRoute(), testID: "sidebar-recent" },
  notes: { route: buildNotesRoute(), testID: "sidebar-notes" },
};

function SidebarShortcutRow({ id, onBeforeNavigate }: SidebarNavRowProps & { id: ShortcutId }) {
  if (id === "new-workspace") return <SidebarNewWorkspaceRow onBeforeNavigate={onBeforeNavigate} />;
  if (id === "search") return <SidebarSearchRow />;
  if (id === "quick-input") return <SidebarQuickInputRow onBeforeNavigate={onBeforeNavigate} />;
  return <SidebarRouteRow id={id} onBeforeNavigate={onBeforeNavigate} />;
}

function SidebarRouteRow({
  id,
  onBeforeNavigate,
}: SidebarNavRowProps & { id: keyof typeof SHORTCUT_ROUTES }) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const { route, testID } = SHORTCUT_ROUTES[id];
  const handlePress = useCallback(() => {
    onBeforeNavigate?.();
    router.push(route);
  }, [onBeforeNavigate, route]);

  return (
    <SidebarHeaderRow
      icon={builtinSidebarNavIcon(id)}
      label={t(builtinSidebarNavLabelKey(id))}
      onPress={handlePress}
      isActive={pathname === route}
      testID={testID}
      variant="compact"
    />
  );
}

function SidebarNewWorkspaceRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const openNewWorkspace = useOpenNewWorkspace(onBeforeNavigate);
  const keys = useShortcutKeys(builtinSidebarNavShortcutAction("new-workspace"));
  return (
    <SidebarHeaderRow
      icon={builtinSidebarNavIcon("new-workspace")}
      label={t(builtinSidebarNavLabelKey("new-workspace"))}
      onPress={openNewWorkspace}
      shortcutKeys={keys}
      testID="sidebar-shortcut-new-workspace"
      variant="compact"
    />
  );
}

function SidebarSearchRow() {
  const { t } = useTranslation();
  const keys = useShortcutKeys(builtinSidebarNavShortcutAction("search"));
  const setCommandCenterOpen = useKeyboardShortcutsStore((state) => state.setCommandCenterOpen);
  const openSearch = useCallback(() => setCommandCenterOpen(true), [setCommandCenterOpen]);
  return (
    <SidebarHeaderRow
      icon={builtinSidebarNavIcon("search")}
      label={t(builtinSidebarNavLabelKey("search"))}
      onPress={openSearch}
      shortcutKeys={keys}
      testID="sidebar-shortcut-search"
      variant="compact"
    />
  );
}

function useSidebarServerId() {
  const routeServerId = useHostRouteServerId();
  const activeWorkspaceSelection = useActiveWorkspaceSelection();
  const lastWorkspaceSelection = useLastWorkspaceSelection();
  const serverId =
    routeServerId ?? activeWorkspaceSelection?.serverId ?? lastWorkspaceSelection?.serverId ?? null;
  return serverId;
}

function useTeamServerId() {
  const serverId = useSidebarServerId();
  return canShowHostTeam(useHostClientIdentity(serverId)) ? serverId : null;
}

function SidebarTeamRow({ onBeforeNavigate, serverId }: SidebarNavRowProps & { serverId: string }) {
  const { t } = useTranslation();
  const pathname = usePathname();

  const handlePress = useCallback(() => {
    if (!serverId) return;
    onBeforeNavigate?.();
    router.push(buildHostTeamRoute(serverId));
  }, [onBeforeNavigate, serverId]);

  return (
    <SidebarHeaderRow
      icon={UsersRound}
      label={t("sidebar.team.label")}
      onPress={handlePress}
      isActive={pathname.includes("/team")}
      testID="sidebar-team"
      variant="compact"
    />
  );
}

function SidebarQuickInputRow({ onBeforeNavigate }: SidebarNavRowProps) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const serverId = useSidebarServerId();
  const handlePress = useCallback(() => {
    if (!serverId) {
      return;
    }
    onBeforeNavigate?.();
    router.push(buildHostQuickInputRoute(serverId));
  }, [onBeforeNavigate, serverId]);

  return (
    <SidebarHeaderRow
      icon={builtinSidebarNavIcon("quick-input")}
      label={t(builtinSidebarNavLabelKey("quick-input"))}
      onPress={handlePress}
      isActive={pathname.includes("/quick-input")}
      testID="sidebar-quick-input"
      variant="compact"
    />
  );
}

export function resolveOpenNewWorkspaceRoute(
  sessionState: ReturnType<typeof useSessionStore.getState>,
  serverId: string | null,
  workspaceId: string | null,
) {
  if (!serverId) {
    return buildNewWorkspaceRoute();
  }

  const activeWorkspace = selectWorkspace(sessionState, serverId, workspaceId);
  // The next workspace starts where the active one is: with no project when it has none.
  if (activeWorkspace?.projectId === null) {
    const noProject = selectHostFeature(sessionState, serverId, "projectlessWorkspaces");
    return buildNewWorkspaceRoute({ serverId, noProject });
  }
  if (!activeWorkspace?.projectId || !activeWorkspace.projectRootPath) {
    return buildNewWorkspaceRoute({ serverId });
  }
  const supportsWorkspaceMultiplicity = selectHostFeature(
    sessionState,
    serverId,
    "workspaceMultiplicity",
  );
  if (
    !supportsWorkspaceMultiplicity &&
    !canCreateWorktreeForProjectKind(activeWorkspace.projectKind)
  ) {
    return buildNewWorkspaceRoute({ serverId });
  }
  return buildNewWorkspaceRoute({
    serverId,
    sourceDirectory: activeWorkspace.projectRootPath,
    projectId: activeWorkspace.projectId,
  });
}

/**
 * Opens New workspace in the active workspace's project when its host can make another one, or
 * with no project when the active workspace has none.
 */
export function useOpenNewWorkspace(onBeforeNavigate?: () => void): () => void {
  const activeWorkspaceSelection = useActiveWorkspaceSelection();
  const activeWorkspaceServerId = activeWorkspaceSelection?.serverId ?? null;
  const activeWorkspaceId = activeWorkspaceSelection?.workspaceId ?? null;

  return useCallback(() => {
    onBeforeNavigate?.();
    router.navigate(
      resolveOpenNewWorkspaceRoute(
        useSessionStore.getState(),
        activeWorkspaceServerId,
        activeWorkspaceId,
      ),
    );
  }, [activeWorkspaceId, activeWorkspaceServerId, onBeforeNavigate]);
}
