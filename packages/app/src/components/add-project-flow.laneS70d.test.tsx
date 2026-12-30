/** @vitest-environment jsdom */

import React, { forwardRef, useImperativeHandle, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
const runtime = vi.hoisted(() => ({
  hosts: [] as Array<{ serverId: string; label: string }>,
}));
const NO_HOST_REQUEST_7 = { id: 7 };
const NO_HOST_REQUEST_8 = { id: 8 };

function LaneTextInput({
  onChangeText,
  testID,
}: {
  onChangeText?: (value: string) => void;
  testID?: string;
}) {
  const handleChange = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.currentTarget.value),
    [onChangeText],
  );
  return <input data-testid={testID} onChange={handleChange} />;
}

const fixtures = vi.hoisted(() => ({
  connectionStatuses: new Map(),
  featureMap: new Map(),
  emptyPaths: [] as string[],
  query: { data: [], isFetching: false, isError: false },
  t: (key: string) => key,
  openProject: vi.fn(async () => ({ project: null })),
  cloneGithubProject: vi.fn(async () => ({ project: null })),
  setHasHydratedWorkspaces: vi.fn(),
  acceptProjectSnapshot: vi.fn(),
  overlayRegistration: () => {},
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, isFetching: false, isError: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("expo-router", () => ({ router: navigation }));
vi.mock("react-i18next", () => ({
  initReactI18next: { type: "3rdParty", init: () => undefined },
  useTranslation: () => ({ t: fixtures.t }),
}));
vi.mock("react-native", () => ({
  StyleSheet: { absoluteFill: {}, create: () => ({}), flatten: (style: unknown) => style },
  NativeModules: {},
  useWindowDimensions: () => ({ height: 800, width: 1200 }),
  Platform: {
    OS: "web",
    select: <T,>(values: { web?: T; default?: T }) => values.web ?? values.default,
  },
  FlatList: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Image: () => <span />,
  Modal: ({ children, visible }: { children?: ReactNode; visible: boolean }) =>
    visible ? <div>{children}</div> : null,
  Pressable: ({
    children,
    onPress,
    testID,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
    accessibilityLabel?: string;
  }) => (
    <button type="button" data-testid={testID} aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
  ScrollView: forwardRef<HTMLDivElement, { children?: ReactNode; testID?: string }>(
    ({ children, testID }, ref) => (
      <div ref={ref} data-testid={testID}>
        {children}
      </div>
    ),
  ),
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TextInput: LaneTextInput,
  View: forwardRef<
    HTMLDivElement,
    { children?: ReactNode; testID?: string; accessibilityLabel?: string }
  >(({ children, testID, accessibilityLabel }, ref) => (
    <div ref={ref} data-testid={testID} aria-label={accessibilityLabel}>
      {children}
    </div>
  )),
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardProvider: ({ children }: { children?: ReactNode }) => children,
  useKeyboardController: () => ({ setInputMode: () => undefined }),
  KeyboardController: { isVisible: () => false, state: () => ({ height: 0 }) },
}));
vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: ({ children }: { children?: ReactNode }) => children,
  GestureDetector: ({ children }: { children?: ReactNode }) => children,
  Gesture: { Native: () => ({}) },
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    absoluteFill: {},
    create: (factory: unknown) => (typeof factory === "function" ? {} : factory),
    flatten: (style: unknown) => style,
  },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
  useUnistyles: () => ({ theme: { colors: { foreground: "#000" } } }),
}));
vi.mock("lucide-react-native", () => {
  const Icon = (_props: { color?: string; size?: number }) => <span />;
  return {
    ArrowLeft: Icon,
    Folder: Icon,
    FolderOpen: Icon,
    FolderPlus: Icon,
    HardDrive: Icon,
    Plus: Icon,
    Search: Icon,
    Server: Icon,
  };
});
vi.mock("lucide-react-native/icons/folder", () => ({ default: () => <span /> }));
vi.mock("lucide-react-native/icons/folder-plus", () => ({ default: () => <span /> }));
vi.mock("lucide-react-native/icons/plus", () => ({ default: () => <span /> }));
vi.mock("lucide-react-native/icons/check", () => ({ default: () => <span /> }));
vi.mock("lucide-react-native/icons/hard-drive", () => ({ default: () => <span /> }));
vi.mock("lucide-react-native/icons/folder-open", () => ({ default: () => <span /> }));
vi.mock("lucide-react-native/icons/search", () => ({ default: () => <span /> }));
vi.mock("@/components/icons/github-icon", () => ({ GitHubIcon: () => <span /> }));
vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: forwardRef<unknown, { testID?: string; initialValue?: string }>(
    ({ testID, initialValue }, ref) => {
      useImperativeHandle(ref, () => ({ focus: () => {}, replaceText: () => {} }));
      return <input data-testid={testID} defaultValue={initialValue} />;
    },
  ),
}));
vi.mock("@/components/project-picker-options", () => ({
  buildProjectPickerOptions: () => [],
}));
vi.mock("@/components/ui/shortcut", () => ({
  Shortcut: () => null,
  ShortcutToneProvider: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/ui/scroll-reveal", () => ({
  useRevealActiveItem: () => ({
    activeItemRef: { current: null },
    contentRef: () => {},
    onItemLayout: () => {},
    onViewportLayout: () => {},
    onScroll: () => {},
  }),
}));
vi.mock("@/keyboard", () => ({
  ShortcutToneProvider: ({ children }: { children?: ReactNode }) => children,
  useHardwareKeyboardPresent: () => false,
  useShortcutKeys: () => [],
  useOverlayRegistration: () => () => undefined,
}));
vi.mock("@/keyboard/availability", () => ({ useKeyboardShortcutsAvailable: () => false }));
vi.mock("@/constants/layout", () => ({
  getIsElectronRuntime: () => false,
  useIsCompactFormFactor: () => false,
}));
vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/desktop/pick-directory", () => ({ pickDirectory: vi.fn() }));
vi.mock("@/data/query", () => ({
  useFetchQuery: () => fixtures.query,
}));
vi.mock("@/hooks/open-project", () => ({
  getOpenProjectFailureReason: () => null,
  registerProjectDescriptor: vi.fn(),
}));
vi.mock("@/hosts/add-host", () => ({
  useAddHost: () => () => navigation.push(`/settings/add-host/${Date.now()}`),
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({
  useIsLocalDaemon: () => false,
  useLocalDaemonServerId: () => null,
}));
vi.mock("@/hooks/use-open-project", () => ({
  useCloneGithubProject: () => fixtures.cloneGithubProject,
  useOpenProject: () => fixtures.openProject,
}));
vi.mock("@/lib/overlay-root", () => ({
  getOverlayRoot: () => document.body,
  OverlayLayerProvider: ({ children }: { children?: ReactNode }) => children,
  useGlobalWebOverlayLayer: () => 0,
  useGlobalOverlayLayer: () => 0,
  useOverlayLayer: () => 0,
  useOverlayRegistration: () => () => undefined,
  useWebOverlayRegistration: () => fixtures.overlayRegistration,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => runtime.hosts,
  useHostRuntimeClient: () => null,
  useHostRuntimeIsConnected: () => true,
  useHostRuntimeConnectionStatuses: () => fixtures.connectionStatuses,
  getHostRuntimeStore: () => ({ acceptProjectSnapshot: fixtures.acceptProjectSnapshot }),
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeatureMap: () => fixtures.featureMap }));
vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: unknown) => unknown) =>
    selector({ setHasHydratedWorkspaces: fixtures.setHasHydratedWorkspaces }),
}));
vi.mock("@/stores/session-store-hooks", () => ({
  useRecommendedProjectPaths: () => fixtures.emptyPaths,
}));
vi.mock("@/styles/theme", () => ({
  BORDER_WIDTH: { 1: 1 },
  SPACING: { 4: 16 },
  ICON_STROKE_WIDTH: 2,
  ICON_SIZE: { md: 16 },
}));
vi.mock("@/utils/shorten-path", () => ({ shortenPath: (path: string) => path }));
vi.mock("@/utils/shortcut-platform", () => ({ getShortcutOs: () => "other" }));
vi.mock("@/utils/host-routes", () => ({
  buildNewWorkspaceRoute: () => "/new-workspace",
  buildSettingsAddHostRoute: (requestId: number) => `/settings/add-host/${requestId}`,
}));

import { AddProjectFlow } from "@/add-project-flow";

describe("AddProjectFlow lane S workflow", () => {
  beforeEach(() => {
    runtime.hosts = [];
    navigation.push.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows the no-host recovery action and routes to add-host settings", () => {
    vi.spyOn(Date, "now").mockReturnValue(7000);
    const onClose = vi.fn();
    render(<AddProjectFlow request={NO_HOST_REQUEST_7} onClose={onClose} />);

    expect(screen.getByTestId("add-project-flow-add-host")).not.toBeNull();
    fireEvent.click(screen.getByTestId("add-project-flow-add-host"));

    expect(onClose).toHaveBeenCalledOnce();
    expect(navigation.push).toHaveBeenCalledWith("/settings/add-host/7000");
  });

  it("keeps the no-host recovery flow mounted before the add-host action", () => {
    const onClose = vi.fn();
    render(<AddProjectFlow request={NO_HOST_REQUEST_8} onClose={onClose} />);

    expect(screen.getByTestId("add-project-flow")).not.toBeNull();
    expect(screen.getByTestId("add-project-flow-add-host")).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });
});
