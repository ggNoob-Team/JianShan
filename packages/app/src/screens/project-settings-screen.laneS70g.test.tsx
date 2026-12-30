/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({
  query: {
    data: undefined,
    isLoading: false,
    isError: true,
    error: new Error("host offline"),
    refetch: vi.fn(),
  },
  client: {} as object | null,
}));

vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});
vi.mock("react-native", () => ({
  Pressable: ({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  FlatList: () => null,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Image: () => null,
  TextInput: () => null,
  Keyboard: { dismiss: vi.fn() },
  StyleSheet: { create: () => ({}) },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => false,
    addEventListener: () => ({ remove: () => undefined }),
  },
  Animated: {
    View: "div",
    Text: "span",
    Value: class Value {
      constructor(public value = 0) {}
    },
    createAnimatedComponent: (component: unknown) => component,
  },
  Dimensions: {
    get: () => ({ width: 480, height: 800 }),
    addEventListener: () => ({ remove: () => undefined }),
  },
  Platform: {
    OS: "web",
    select: (options: { web?: unknown; default?: unknown }) => options.web ?? options.default,
  },
}));
vi.mock("expo-router/react-navigation", () => ({ useFocusEffect: () => undefined }));
vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TapGestureHandler: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-reanimated", () => ({
  useSharedValue: (value: unknown) => ({ value }),
  useAnimatedStyle: () => ({}),
  runOnJS: (callback: (...args: never[]) => unknown) => callback,
  withTiming: (value: unknown) => value,
  makeMutable: (value: unknown) => ({ value }),
  Keyframe: class Keyframe {
    duration() {
      return this;
    }
  },
  default: { createAnimatedComponent: (component: unknown) => component },
  Easing: { linear: (value: number) => value, bezier: () => (value: number) => value },
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({ iconColor: { color: "#aaa" } }) },
  withUnistyles: (component: unknown) => component,
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => runtime.query,
  useMutation: () => ({ isPending: false, mutate: vi.fn() }),
  useQueryClient: () => ({ setQueryData: vi.fn() }),
}));
vi.mock("lucide-react-native", () => {
  const Icon = () => <span />;
  return { ArrowLeft: Icon, MoreVertical: Icon, Pencil: Icon, Plus: Icon };
});
vi.mock("@/components/project-icon-view", () => ({ ProjectIconView: () => null }));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: ReactNode }) => children,
  DropdownMenuContent: ({ children }: { children?: ReactNode }) => children,
  DropdownMenuItem: () => null,
  DropdownMenuTrigger: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/ui/alert", () => ({
  Alert: ({
    title,
    description,
    children,
    testID,
  }: {
    title?: string;
    description?: string;
    children?: ReactNode;
    testID?: string;
  }) => (
    <div role="alert" data-testid={testID}>
      <span>{title}</span>
      <span>{description}</span>
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/external-link", () => ({ ExternalLink: () => null }));
vi.mock("@/components/ui/loading-spinner", () => ({
  LoadingSpinner: () => <span data-testid="loading" />,
}));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));
vi.mock("@/components/adaptive-modal-sheet", () => ({ AdaptiveModalSheet: () => null }));
vi.mock("@/components/project-edit-sheet", () => ({ ProjectEditSheet: () => null }));
vi.mock("@/components/ui/text-input", () => ({ EditingTextInput: () => <input /> }));
vi.mock("@/components/settings-textarea", () => ({ SettingsTextAreaCard: () => null }));
vi.mock("@/components/settings/headings/settings-group", () => ({
  SettingsGroup: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ children, title }: { children?: ReactNode; title?: string }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));
vi.mock("@/styles/settings", () => ({
  settingsStyles: { card: {}, row: {}, rowContent: {}, rowTitle: {}, rowHint: {} },
}));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => ({ projects: [] }) }));
vi.mock("@/projects/icons", () => ({ useProjectIcons: () => new Map() }));
vi.mock("@/projects/icon-target", () => ({ createProjectIconTarget: () => null }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeSnapshot: () => ({ connectionStatus: "online" }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => false }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn() }));
vi.mock("@/utils/project-config-form", () => ({
  applyDraftToConfig: vi.fn(),
  configToDraft: () => ({}),
  METADATA_PROMPT_KEYS: [],
}));
vi.mock("@/utils/projects", () => ({
  getProjectSummaryForHostProject: () => ({
    viewKey: "host-a:project-a",
    projectName: "Project A",
  }),
  getProjectHostEntry: () => ({
    serverId: "host-a",
    repoRoot: "/repo/project-a",
    projectName: "Project A",
    isOnline: true,
    projectCustomName: null,
    customIconRevision: null,
  }),
}));

import ProjectSettingsScreen from "./project-settings-screen";

describe("ProjectSettingsScreen lane S workflow", () => {
  beforeEach(() => {
    runtime.query = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("host offline"),
      refetch: vi.fn(),
    };
  });

  afterEach(() => cleanup());

  it("shows a visible transport failure and retries the project config read", () => {
    const onBack = vi.fn();
    render(
      <ProjectSettingsScreen serverId="host-a" projectId="project-a" onBackToProjects={onBack} />,
    );

    expect(screen.getByTestId("read-transport-callout")).not.toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("host offline");
    fireEvent.click(screen.getByTestId("read-transport-callout-action-0"));
    expect(runtime.query.refetch).toHaveBeenCalledOnce();
  });

  it("keeps the no-editable-target recovery action visible when the client is unavailable", () => {
    runtime.client = null;
    const onBack = vi.fn();
    render(
      <ProjectSettingsScreen serverId="host-a" projectId="project-a" onBackToProjects={onBack} />,
    );

    expect(screen.getByText("settings.project.noEditableTarget")).not.toBeNull();
    expect(onBack).not.toHaveBeenCalled();
    runtime.client = {};
  });
});
