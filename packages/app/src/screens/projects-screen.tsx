import { useCallback, useEffect, useMemo, useState, type Ref } from "react";
import {
  Pressable,
  Text,
  View,
  type GestureResponderEvent,
  type PressableStateCallbackType,
} from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ArrowDown, ArrowUp, ChevronRight, GripVertical, Trash2 } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { DraggableList } from "@/components/draggable-list";
import type {
  DraggableListDragHandleProps,
  DraggableRenderItemInfo,
} from "@/components/draggable-list.types";
import { ProjectIconView } from "@/components/project-icon-view";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useSidebarProjectRemove } from "@/components/sidebar/project-actions";
import { isWeb } from "@/constants/platform";
import { useProjects, type ProjectHostError } from "@/hooks/use-projects";
import { appendMissingOrderKeys, applyStoredOrdering } from "@/hooks/sidebar-workspaces-view-model";
import { useProjectIcons } from "@/projects/icons";
import { createProjectIconTarget } from "@/projects/icon-target";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import { settingsStyles } from "@/styles/settings";
import { openProjectSettings } from "@/navigation/settings-navigation";
import type { ProjectHostEntry, ProjectSummary } from "@/utils/projects";
import { hasVisibleOrderChanged, mergeWithRemainder } from "@/utils/sidebar-reorder";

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
    ({ item, index, isActive, drag, dragHandleProps }: DraggableRenderItemInfo<HostProject>) => (
      <ProjectRow
        project={item.project}
        host={item.host}
        isFirst={index === 0}
        isLast={index === orderedHostProjects.length - 1}
        isDragging={isActive}
        drag={drag}
        dragHandleProps={dragHandleProps}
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
      <View style={settingsStyles.card}>
        <DraggableList
          data={orderedHostProjects}
          keyExtractor={hostProjectKey}
          renderItem={renderProject}
          onDragEnd={handleProjectDragEnd}
          scrollEnabled={false}
          useDragHandle
          testID="projects-draggable-list"
        />
      </View>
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
  drag: () => void;
  dragHandleProps?: DraggableListDragHandleProps;
  iconDataUri: string | null;
  onMove: (projectViewKey: string, direction: "up" | "down") => void;
}

function ProjectRow({
  project,
  host,
  isFirst,
  isLast,
  isDragging,
  drag,
  dragHandleProps,
  iconDataUri,
  onMove,
}: ProjectRowProps) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const { viewKey } = project;
  const { projectName } = host;
  const canReorder = !(isFirst && isLast);
  const [isHovered, setIsHovered] = useState(false);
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
  const handleHoverIn = useCallback(() => setIsHovered(true), []);
  const handleHoverOut = useCallback(() => setIsHovered(false), []);
  const rowPressableStyle = useCallback(
    ({ pressed }: PressableStateCallbackType) => [
      styles.rowMainButton,
      pressed && styles.rowPressed,
    ],
    [],
  );

  const rowStyle = useMemo(
    () => [
      settingsStyles.row,
      !isFirst && settingsStyles.rowBorder,
      styles.row,
      isHovered && styles.rowHovered,
      isDragging && styles.rowDragging,
    ],
    [isDragging, isFirst, isHovered],
  );

  return (
    <View style={rowStyle}>
      <Pressable
        style={rowPressableStyle}
        onPress={handleNavigate}
        onHoverIn={handleHoverIn}
        onHoverOut={handleHoverOut}
        accessibilityRole="button"
        accessibilityLabel={t("settings.projectList.editProject", { projectName })}
        testID={`project-row-${viewKey}`}
      >
        <View style={styles.rowMain}>
          <View style={styles.leading}>
            <ProjectRowIcon
              iconDataUri={iconDataUri}
              projectName={projectName}
              projectViewKey={viewKey}
            />
          </View>
          <Text style={settingsStyles.rowTitle} numberOfLines={1}>
            {projectName}
          </Text>
        </View>
      </Pressable>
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
          onPress={handleRemoveProject}
          loading={isRemovingProject}
          disabled={isRemovingProject}
          accessibilityLabel={t("sidebar.project.actions.remove")}
          testID={`project-remove-${viewKey}`}
        />
        <ChevronRight size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />
      </View>
      {canReorder ? (
        <ProjectDragHandle
          accessibilityLabel={t("settings.projectList.reorderProject", { projectName })}
          drag={drag}
          dragHandleProps={dragHandleProps}
          style={styles.dragHandle}
          testID={`project-drag-${viewKey}`}
        />
      ) : null}
    </View>
  );
}

function ProjectDragHandle({
  accessibilityLabel,
  drag,
  dragHandleProps,
  style,
  testID,
}: {
  accessibilityLabel: string;
  drag: () => void;
  dragHandleProps?: DraggableListDragHandleProps;
  style: object;
  testID: string;
}) {
  const { theme } = useUnistyles();
  const grip = <GripVertical size={theme.iconSize.sm} color={theme.colors.foregroundMuted} />;

  if (isWeb && dragHandleProps) {
    return (
      <View
        {...(dragHandleProps.attributes ?? {})}
        {...(dragHandleProps.listeners ?? {})}
        ref={dragHandleProps.setActivatorNodeRef as unknown as Ref<View>}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        style={style}
        testID={testID}
      >
        {grip}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      delayLongPress={180}
      onLongPress={drag}
      style={style}
      testID={testID}
    >
      {grip}
    </Pressable>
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
  row: {
    position: "relative",
    gap: theme.spacing[3],
  },
  rowMainButton: {
    flex: 1,
    minWidth: 0,
  },
  rowMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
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
  rowHovered: {
    backgroundColor: theme.colors.surface2,
  },
  rowDragging: {
    backgroundColor: theme.colors.surface3,
  },
  rowPressed: {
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
