/** @vitest-environment jsdom */

import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ProviderSelectionModelRow,
  ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import type { ModelBrowserState } from "./model-browser";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: "3rdParty", init: () => {} },
}));

function MockTextInput({
  value,
  onChangeText,
}: {
  value?: string;
  onChangeText?: (value: string) => void;
}) {
  const handleChange = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      onChangeText?.(event.currentTarget.value);
    },
    [onChangeText],
  );
  return <input value={value} onChange={handleChange} />;
}

vi.mock("react-native", () => ({
  Image: () => <span data-testid="image" />,
  FlatList: ({
    data,
    renderItem,
    ListHeaderComponent,
  }: {
    data: unknown[];
    renderItem: (input: { item: unknown }) => ReactNode;
    ListHeaderComponent?: ReactNode;
  }) => (
    <div>
      {ListHeaderComponent}
      {data.map((item) => {
        const key =
          typeof item === "object" && item !== null && "favoriteKey" in item
            ? String(item.favoriteKey)
            : JSON.stringify(item);
        return <React.Fragment key={key}>{renderItem({ item })}</React.Fragment>;
      })}
    </div>
  ),
  Platform: {
    OS: "web",
    select: <T,>(options: { web?: T; default?: T }) => options.web ?? options.default,
  },
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
    accessibilityRole,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    testID?: string;
  }) => (
    <button
      type="button"
      aria-label={accessibilityLabel}
      role={accessibilityRole}
      data-testid={testID}
      onClick={onPress}
    >
      {children}
    </button>
  ),
  ScrollView: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  TextInput: MockTextInput,
  View: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({ children, visible }: { children?: ReactNode; visible?: boolean }) =>
    visible ? <div>{children}</div> : null,
  AdaptiveTextInput: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/isolated-bottom-sheet-modal", () => ({
  IsolatedBottomSheetModal: ({ children, visible }: { children?: ReactNode; visible?: boolean }) =>
    visible ? <div>{children}</div> : null,
  SheetVisibleFrame: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  useIsolatedBottomSheetVisibility: () => ({
    handleSheetChange: () => undefined,
    handleSheetDismiss: () => undefined,
    sheetRef: { current: null },
  }),
}));
vi.mock("@/components/ui/scroll-view", () => ({
  FlatList: (props: { children?: ReactNode }) => <div>{props.children}</div>,
  ScrollView: ({ children, testID }: { children?: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: "div", Text: "span", Image: "img" },
  FadeIn: { duration: () => undefined },
  FadeOut: { duration: () => undefined },
}));
vi.mock("react-native-gesture-handler", () => {
  const createGesture = () => {
    const gesture = {
      maxDistance: () => gesture,
      shouldCancelWhenOutside: () => gesture,
      shouldActivateOnStart: () => gesture,
      disallowInterruption: () => gesture,
      runOnJS: () => gesture,
      onBegin: () => gesture,
      onEnd: () => gesture,
      onFinalize: () => gesture,
      hitSlop: () => gesture,
      simultaneousWithExternalGesture: () => gesture,
    };
    return gesture;
  };
  return {
    Gesture: { Native: createGesture, Tap: createGesture },
    GestureDetector: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  };
});
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: () => ({
      providerIconForeground: { color: "#fff" },
      providerIconMuted: { color: "#aaa" },
    }),
  },
  withUnistyles: (Component: React.ComponentType<Record<string, unknown>>) => Component,
}));
vi.mock("lucide-react-native", () => {
  const Icon = () => <span />;
  return {
    AlertTriangle: Icon,
    Check: Icon,
    ChevronRight: Icon,
    Pencil: Icon,
    Plus: Icon,
    Search: Icon,
    Settings: Icon,
  };
});
vi.mock("@/agent-profiles", () => ({
  AgentProfileGlyph: () => <span />,
}));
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
    <button type="button" onClick={onPress} data-testid={testID}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => <span /> }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => children,
  TooltipContent: () => null,
  TooltipTrigger: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("@/components/provider-icons", () => ({ useProviderIcon: () => () => <span /> }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/constants/platform", () => ({ isNative: false, isWeb: true }));
vi.mock("@/stores/provider-settings-store", () => ({
  useProviderSettingsStore: { getState: () => ({ open: vi.fn() }) },
}));
vi.mock("@/lib/overlay-root", () => ({ useCurrentOverlayLayer: () => null }));

import { ModelBrowser } from "./model-browser";

function modelRow(overrides: Partial<ProviderSelectionModelRow> = {}): ProviderSelectionModelRow {
  return {
    favoriteKey: "mock:model-a",
    provider: "mock",
    providerLabel: "Mock",
    modelId: "model-a",
    modelLabel: "Model A",
    description: "Fast test model",
    ...overrides,
  };
}

function provider(rows: ProviderSelectionModelRow[]): ProviderSelectorProvider {
  return { id: "mock", label: "Mock provider", modelSelection: { kind: "models", rows } };
}

function state(view: ModelBrowserState["view"]): ModelBrowserState {
  return {
    serverId: "host-a",
    providers: [provider([modelRow()])],
    selectedProvider: "",
    selectedModel: "",
    profiles: null,
    view,
    searchQuery: "",
    isSearchFocused: false,
    header: { title: "Models" },
    keyboard: { keys: [], onKeyDown: () => false },
    explicitActiveKey: null,
    preferredActiveKey: null,
    setActiveKey: vi.fn(),
    focusSearchInput: vi.fn(),
    selectedModelLabel: "Select model",
    triggerLabel: "Select model",
    desktopFixedHeight: undefined,
    isProviderView: view.kind === "provider",
    prepareToOpen: vi.fn(),
    showAll: vi.fn(),
    reset: vi.fn(),
    drillDown: vi.fn(),
    registerKeyboardHandler: vi.fn(),
  };
}

describe("ModelBrowser lane S workflow", () => {
  afterEach(() => cleanup());

  it("drills from the provider list into models and reports the selected model", () => {
    const onSelect = vi.fn();
    const browserState = state({ kind: "all" });
    const { rerender } = render(<ModelBrowser state={browserState} onSelect={onSelect} />);

    fireEvent.click(screen.getByTestId("model-provider-mock"));
    expect(browserState.drillDown).toHaveBeenCalledWith("mock", "Mock provider");

    rerender(
      <ModelBrowser
        state={state({ kind: "provider", providerId: "mock", providerLabel: "Mock provider" })}
        onSelect={onSelect}
      />,
    );
    fireEvent.click(screen.getByTestId("model-row-mock-model-a"));

    expect(onSelect).toHaveBeenCalledWith("mock", "model-a");
  });

  it("shows an explicit empty-search state when no provider model matches", () => {
    const browserState = state({ kind: "all" });
    browserState.searchQuery = "missing";
    browserState.isSearchFocused = true;

    render(<ModelBrowser state={browserState} onSelect={vi.fn()} />);

    expect(screen.getByTestId("model-search-empty")).not.toBeNull();
    expect(screen.getByText("modelSelector.noMatchesForQuery")).not.toBeNull();
  });
});
