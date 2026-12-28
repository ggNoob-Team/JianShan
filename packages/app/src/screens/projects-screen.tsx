import { useCallback, useEffect, useMemo } from "react";
import { Text, View, type GestureResponderEvent } from "react-native";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import GripVertical from "lucide-react-native/icons/grip-vertical";
import Trash2 from "lucide-react-native/icons/trash";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { DraggableList, DraggableListHandle } from "@/components/draggable-list";
import type { DraggableRenderItemInfo } from "@/components/draggable-list.types";
import { ProjectIconView } from "@/components/project-icon-view";
import { Button } from "@/components/ui/button";
import { SettingsCard, SettingsDetailRow } from "@/components/settings";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useSidebarProjectRemove } from "@/components/sidebar/project-actions";
import { ICON_SIZE } from "@/styles/theme";
import { useProjects, type ProjectHostError } from "@/hooks/use-projects";
import { appendMissingOrderKeys, applyStoredOrdering } from "@/hooks/sidebar-workspaces-view-model";
import { useProjectIcons } from "@/projects/icons";
import { createProjectIconTarget } from "@/projects/icon-target";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { settingsStyles } from "@/styles/settings";
import { openProjectSettings } from "@/navigation/settings-navigation";
import type { ProjectHostEntry, ProjectSummary } from "@/utils/projects";
import { hasVisibleOrderChanged, mergeWithRemainder } from "@/utils/sidebar-reorder";

const DragGrip = withUnistyles(GripVertical, (theme) => ({ color: theme.colors.foregroundMuted }));

interface ProjectsScreenProps {
  serverId: string;
}

interface HostProject {
  project: ProjectSummary;
  host: ProjectHostEntry;
}

const EMPTY_PROJECT_ORDER: string[] = [];

function hostProjectKey({ host }: HostProject): string {
  return host.projectId;
}

export default function ProjectsScreen({ serverId }: ProjectsScreenProps) {
  const { t } = useTranslation();
  const { projects, hostErrors, isLoading } = useProjects();
  const projectOrder = useSidebarOrderStore((state) => state.projectOrder ?? EMPTY_PROJECT_ORDER);
  const getProjectOrder = useSidebarOrderStore((state) => state.getProjectOrder);
  const setProjectOrder = useSidebarOrderStore((state) => state.setProjectOrder);
  const hostProjects = useMemo<HostProject[]>(
    () =>
      projects.flatMap((project) =>
        project.hosts
          .filter((host) => host.serverId === serverId)
          .map((host) => ({ project, host })),
      ),
    [projects, serverId],
  );
  const orderedHostProjects = useMemo(
    () =>
      applyStoredOrdering({
        items: hostProjects,
        storedOrder: projectOrder,
        getKey: ({ project }) => project.viewKey,
      }),
    [hostProjects, projectOrder],
  );
  useEffect(() => {
    if (hostProjects.length === 0) {
      return;
    }
    const nextOrder = appendMissingOrderKeys({
      currentOrder: projectOrder,
      visibleKeys: hostProjects.map(({ project }) => project.viewKey),
    });
    if (nextOrder !== projectOrder) {
      setProjectOrder(nextOrder);
    }
  }, [hostProjects, projectOrder, setProjectOrder]);
  const moveProject = useCallback(
    (projectViewKey: string, direction: "up" | "down") => {
      const index = orderedHostProjects.findIndex(
        ({ project }) => project.viewKey === projectViewKey,
      );
      const targetIndex = direction === "up" ? index - 1 : index + 1;
      if (index < 0 || targetIndex < 0 || targetIndex >= orderedHostProjects.length) {
        return;
      }

      const reordered = [...orderedHostProjects];
      [reordered[index], reordered[targetIndex]] = [reordered[targetIndex]!, reordered[index]!];
      const reorderedVisibleKeys = reordered.map(({ project }) => project.viewKey);
      const currentOrder = getProjectOrder();
      if (!hasVisibleOrderChanged({ currentOrder, reorderedVisibleKeys })) {
        return;
      }

      setProjectOrder(
        mergeWithRemainder({
          currentOrder,
          reorderedVisibleKeys,
        }),
      );
    },
    [getProjectOrder, orderedHostProjects, setProjectOrder],
  );
  const handleProjectDragEnd = useCallback(
    (next: HostProject[]) => {
      const reorderedVisibleKeys = next.map(({ project }) => project.viewKey);
      const currentOrder = getProjectOrder();
      if (!hasVisibleOrderChanged({ currentOrder, reorderedVisibleKeys })) {
        return;
      }
      setProjectOrder(mergeWithRemainder({ currentOrder, reorderedVisibleKeys }));
    },
    [getProjectOrder, setProjectOrder],
  );
  const scopedErrors = hostErrors.filter((error) => error.serverId === serverId);
  const iconTargets = useMemo(
    () =>
      hostProjects.flatMap(({ project, host }) => {
        const target = createProjectIconTarget({
          projectViewKey: project.viewKey,
          placement: { ...host, iconWorkingDir: host.repoRoot },
        });
        return target ? [target] : [];
      }),
    [hostProjects],
  );
  const iconDataByProjectViewKey = useProjectIcons({
    projects: iconTargets,
  });
  const renderProject = useCallback(
    ({ item, index, isActive }: DraggableRenderItemInfo<HostProject>) => (
      <ProjectRow
        project={item.project}
        host={item.host}
        isFirst={index === 0}
        isLast={index === orderedHostProjects.length - 1}
        isDragging={isActive}
        iconDataUri={iconDataByProjectViewKey.get(item.project.viewKey) ?? null}
        onMove={moveProject}
      />
    ),
    [iconDataByProjectViewKey, moveProject, orderedHostProjects.length],
  );

  if (isLoading && hostProjects.length === 0) {
    return (
      <View style={styles.centered} testID="projects-list">
        <LoadingSpinner size="large" color={styles.spinnerColor.color} />
      </View>
    );
  }

  if (hostProjects.length === 0) {
    return (
      <View style={styles.centered} testID="projects-list">
        <Text style={styles.emptyText}>{t("sidebar.project.empty.title")}</Text>
      </View>
    );
  }

  return (
    <View testID="projects-list">
      {scopedErrors.length > 0 ? <HostErrorsBanner errors={scopedErrors} /> : null}
      <SettingsCard>
        <DraggableList
          data={orderedHostProjects}
          keyExtractor={hostProjectKey}
          renderItem={renderProject}
          onDragEnd={handleProjectDragEnd}
          scrollEnabled={false}
          useDragHandle
          testID="projects-draggable-list"
        />
      </SettingsCard>
    </View>
  );
}

function HostErrorsBanner({ errors }: { errors: ProjectHostError[] }) {
  const { t } = useTranslation();
  return (
    <View style={styles.errorsBanner} testID="projects-host-errors">
      {errors.map((error) => (
        <Text key={error.serverId} style={styles.errorsBannerText}>
          {t("settings.projectList.hostLoadFailed", {
            hostName: error.serverName,
            message: error.message,
          })}
        </Text>
      ))}
    </View>
  );
}

interface ProjectRowProps {
  project: ProjectSummary;
  host: ProjectHostEntry;
  isFirst: boolean;
  isLast: boolean;
  isDragging: boolean;
  iconDataUri: string | null;
  onMove: (projectViewKey: string, direction: "up" | "down") => void;
}

function ProjectRow({
  project,
  host,
  isFirst,
  isLast,
  isDragging,
  iconDataUri,
  onMove,
}: ProjectRowProps) {
  const { t } = useTranslation();
  const { viewKey } = project;
  const { projectName } = host;
  const canReorder = !(isFirst && isLast);
  const { isRemovingProject, handleRemoveProject } = useSidebarProjectRemove({
    project,
    displayName: projectName,
  });
  const handleNavigate = useCallback(() => {
    openProjectSettings(host.serverId, host.projectId);
  }, [host.projectId, host.serverId]);
  const handleMoveUp = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      onMove(viewKey, "up");
    },
    [onMove, viewKey],
  );
  const handleMoveDown = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      onMove(viewKey, "down");
    },
    [onMove, viewKey],
  );
  const handleRemove = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      handleRemoveProject();
    },
    [handleRemoveProject],
  );
  const leading = useMemo(
    () => (
      <View style={styles.leading}>
        <ProjectRowIcon
          iconDataUri={iconDataUri}
          projectName={projectName}
          projectViewKey={viewKey}
        />
      </View>
    ),
    [iconDataUri, projectName, viewKey],
  );
  const controls = useMemo(
    () => (
      <View style={styles.rowActions}>
        {canReorder ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={ArrowUp}
              onPress={handleMoveUp}
              disabled={isFirst}
              accessibilityLabel={t("settings.appearance.sidebar.moveUp")}
              testID={`project-move-up-${viewKey}`}
            />
            <Button
              variant="ghost"
              size="sm"
              leftIcon={ArrowDown}
              onPress={handleMoveDown}
              disabled={isLast}
              accessibilityLabel={t("settings.appearance.sidebar.moveDown")}
              testID={`project-move-down-${viewKey}`}
            />
          </>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          leftIcon={Trash2}
          onPress={handleRemove}
          loading={isRemovingProject}
          disabled={isRemovingProject}
          accessibilityLabel={t("sidebar.project.actions.remove")}
          testID={`project-remove-${viewKey}`}
        />
      </View>
    ),
    [
      canReorder,
      handleMoveUp,
      handleMoveDown,
      handleRemove,
      isFirst,
      isLast,
      isRemovingProject,
      t,
      viewKey,
    ],
  );
  return (
    <View style={[!isFirst && settingsStyles.rowBorder, isDragging && styles.rowDragging]}>
      <SettingsDetailRow
        leading={leading}
        label={projectName}
        onPress={handleNavigate}
        accessibilityLabel={t("settings.projectList.editProject", { projectName })}
        testID={`project-row-${viewKey}`}
        control={controls}
      />
      {canReorder ? (
        <DraggableListHandle
          accessibilityLabel={t("settings.projectList.reorderProject", { projectName })}
          style={styles.dragHandle}
          testID={`project-drag-${viewKey}`}
        >
          <DragGrip size={ICON_SIZE.sm} />
        </DraggableListHandle>
      ) : null}
    </View>
  );
}

function ProjectRowIcon({
  iconDataUri,
  projectName,
  projectViewKey,
}: {
  iconDataUri: string | null;
  projectName: string;
  projectViewKey: string;
}) {
  const initial = projectName.trim().charAt(0).toUpperCase() || "?";
  return (
    <ProjectIconView
      iconDataUri={iconDataUri}
      initial={initial}
      projectViewKey={projectViewKey}
      size={16}
      textStyle={styles.iconFallbackText}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[6],
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  errorsBanner: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    marginBottom: theme.spacing[3],
    gap: theme.spacing[1],
  },
  errorsBannerText: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
  },
  dragHandle: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    width: theme.spacing[4],
    alignItems: "center",
    justifyContent: "center",
  },
  rowActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexShrink: 0,
  },
  rowDragging: {
    backgroundColor: theme.colors.surface3,
  },
  leading: {
    width: 16,
    height: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  iconFallbackText: {
    fontSize: theme.fontSize.sm,
  },
  spinnerColor: {
    color: theme.colors.foregroundMuted,
  },
}));
