/** @vitest-environment jsdom */
import React, { useCallback, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComboboxItem } from "@/components/ui/combobox";
import {
  SelectField,
  type SelectFieldDisplay,
  type SelectFieldOption,
} from "@/components/ui/select-field";

interface DomProps {
  accessibilityLabel?: string;
  accessibilityRole?: string;
  children?: React.ReactNode | ((state: { hovered: boolean; pressed: boolean }) => React.ReactNode);
  disabled?: boolean;
  onBlur?: React.FocusEventHandler<HTMLElement>;
  onFocus?: React.FocusEventHandler<HTMLElement>;
  onPress?: React.MouseEventHandler<HTMLElement>;
  role?: string;
  tabIndex?: number;
  testID?: string;
}

const theme = vi.hoisted(() => ({
  colors: {
    foreground: "#fff",
    foregroundMuted: "#aaa",
    surface0: "#111",
    surface1: "#181818",
    surface2: "#222",
    surface3: "#333",
    border: "#444",
    borderAccent: "#555",
    accent: "#08f",
    palette: {
      zinc: { 600: "#52525b" },
      green: { 500: "#22c55e" },
      red: { 300: "#fca5a5" },
    },
  },
  borderRadius: { md: 6, lg: 8, xl: 12, "2xl": 16 },
  spacing: { 1: 4, 2: 8, 3: 12, 6: 24, 8: 32 },
  fontSize: { sm: 13, base: 15 },
  fontWeight: { normal: "400", medium: "500" },
}));

vi.mock("@/components/ui/text-input", () => ({
  EditingTextInput: ({
    onChangeText,
    onSubmitEditing,
    placeholder,
  }: {
    onChangeText?: (value: string) => void;
    onSubmitEditing?: () => void;
    placeholder?: string;
  }) => {
    const handleChange = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.currentTarget.value),
      [onChangeText],
    );
    const handleKeyDown = React.useCallback(
      (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") onSubmitEditing?.();
      },
      [onSubmitEditing],
    );
    return <input placeholder={placeholder} onChange={handleChange} onKeyDown={handleKeyDown} />;
  },
}));
vi.mock("./density-icon", () => ({ DensityIcon: () => <span data-testid="density-icon" /> }));
vi.mock("@/actions", () => ({
  ActionCover: ({ children }: { children?: React.ReactNode }) => children,
  ActionScope: ({ children }: { children?: React.ReactNode }) => children,
  useActionScope: () => ({ register: () => undefined }),
}));
vi.mock("@/keyboard", () => ({
  useOverlayRegistration: ({
    onKeyDown,
  }: {
    onKeyDown: (event: { key: string; preventDefault: () => void }) => boolean;
  }) => {
    const registrationRef = React.useRef<{
      node: HTMLElement;
      handler: (event: Event) => void;
    } | null>(null);
    return {
      ref: (node: HTMLElement | null) => {
        if (registrationRef.current) {
          registrationRef.current.node.removeEventListener(
            "keydown",
            registrationRef.current.handler,
          );
          registrationRef.current = null;
        }
        if (!node) return;
        const handler = (event: Event) => {
          if (!(event instanceof KeyboardEvent)) return;
          onKeyDown({ key: event.key, preventDefault: () => event.preventDefault() });
        };
        node.addEventListener("keydown", handler);
        registrationRef.current = { node, handler };
      },
      actionScope: null,
    };
  },
}));
vi.mock("@/components/retained-panel", () => ({ useRetainedPanelActive: () => true }));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: () => new Proxy({}, { get: () => ({}) }),
  },
  useUnistyles: () => ({ theme }),
  withUnistyles:
    (Component: React.ComponentType<Record<string, unknown>>) =>
    ({ uniProps, ...props }: { uniProps?: (value: typeof theme) => Record<string, unknown> }) => (
      <Component {...props} {...(uniProps ? uniProps(theme) : {})} />
    ),
}));

vi.mock("lucide-react-native", () => ({
  Check: () => <span data-testid="icon-check" />,
  ChevronDown: () => <span data-testid="icon-chevron-down" />,
  File: () => <span data-testid="icon-file" />,
  Folder: () => <span data-testid="icon-folder" />,
  Search: () => <span data-testid="icon-search" />,
}));

vi.mock("react-native", async () => {
  const ReactModule = await import("react");

  const DomView = ReactModule.forwardRef<HTMLDivElement, DomProps>(function DomView(
    { accessibilityLabel, accessibilityRole, children, role, tabIndex, testID },
    ref,
  ) {
    const renderedChildren =
      typeof children === "function" ? children({ hovered: false, pressed: false }) : children;
    return (
      <div
        ref={ref}
        aria-label={accessibilityLabel}
        data-testid={testID}
        role={role ?? accessibilityRole}
        tabIndex={tabIndex}
      >
        {renderedChildren}
      </div>
    );
  });

  const DomPressable = ReactModule.forwardRef<HTMLButtonElement, DomProps>(function DomPressable(
    {
      accessibilityLabel,
      accessibilityRole,
      children,
      disabled,
      onBlur,
      onFocus,
      onPress,
      role,
      tabIndex,
      testID,
    },
    ref,
  ) {
    const renderedChildren =
      typeof children === "function" ? children({ hovered: false, pressed: false }) : children;
    return (
      <button
        ref={ref}
        aria-label={accessibilityLabel}
        data-testid={testID}
        disabled={disabled}
        onBlur={onBlur}
        onClick={onPress}
        onFocus={onFocus}
        role={role ?? accessibilityRole}
        tabIndex={tabIndex}
        type="button"
      >
        {renderedChildren}
      </button>
    );
  });

  const DomScrollView = ReactModule.forwardRef<HTMLDivElement, DomProps>(function DomScrollView(
    { children, testID },
    ref,
  ) {
    ReactModule.useImperativeHandle(ref, () =>
      Object.assign(document.createElement("div"), {
        scrollTo: () => undefined,
        scrollToEnd: () => undefined,
      }),
    );
    const renderedChildren =
      typeof children === "function" ? children({ hovered: false, pressed: false }) : children;
    return <div data-testid={testID}>{renderedChildren}</div>;
  });

  return {
    Animated: { View: "div", Text: "span", Image: "img" },
    StyleSheet: { create: () => ({}) },
    Modal: ({ children, visible }: { children?: React.ReactNode; visible?: boolean }) =>
      visible ? <div>{children}</div> : null,
    Platform: {
      OS: "web",
      select: (values: Record<string, unknown>) => values.web ?? values.default,
    },
    Pressable: DomPressable,
    ScrollView: DomScrollView,
    StatusBar: { currentHeight: 0 },
    Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
    View: DomView,
    useWindowDimensions: () => ({ height: 768, width: 1024 }),
  };
});

vi.mock("@/constants/platform", () => ({
  isNative: false,
  isWeb: true,
}));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => false,
}));

vi.mock("react-native-keyboard-controller", () => ({
  KeyboardProvider: ({ children }: { children?: React.ReactNode }) => children,
  useKeyboardController: () => ({ setInputMode: () => undefined }),
  KeyboardController: { isVisible: () => false, state: () => ({ height: 0 }) },
  KeyboardEvents: { addListener: () => ({ remove: () => undefined }) },
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: "div" },
  FadeIn: { duration: () => undefined },
  FadeOut: { duration: () => undefined },
}));

vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: 0 }),
}));

vi.mock("@gorhom/bottom-sheet", () => ({
  BottomSheetScrollView: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@floating-ui/react-native", () => ({
  flip: () => ({}),
  offset: () => ({}),
  shift: () => ({}),
  size: () => ({}),
  useFloating: () => ({
    floatingStyles: { left: 24, top: 80 },
    refs: {
      setFloating: () => undefined,
      setOffsetParent: () => undefined,
    },
    update: () => undefined,
  }),
}));

vi.mock("@/components/ui/isolated-bottom-sheet-modal", () => ({
  IsolatedBottomSheetModal: () => null,
  SheetVisibleFrame: ({ children }: { children?: React.ReactNode }) => children,
  useIsolatedBottomSheetVisibility: () => ({
    handleSheetChange: () => undefined,
    handleSheetDismiss: () => undefined,
    sheetRef: { current: null },
  }),
}));

vi.mock("@/components/adaptive-modal-sheet", async () => {
  const ReactModule = await import("react");
  const AdaptiveTextInput = ReactModule.forwardRef<
    { focus: () => void },
    { onChangeText?: (text: string) => void; onSubmitEditing?: () => void; placeholder?: string }
  >(function AdaptiveTextInput({ onChangeText, onSubmitEditing, placeholder }, ref) {
    const inputRef = ReactModule.useRef<HTMLInputElement>(null);
    ReactModule.useImperativeHandle(ref, () => ({
      focus: () => inputRef.current?.focus(),
    }));
    const handleChange = ReactModule.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.currentTarget.value),
      [onChangeText],
    );
    const handleKeyDown = ReactModule.useCallback(
      (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === "Enter") onSubmitEditing?.();
      },
      [onSubmitEditing],
    );
    return (
      <input
        ref={inputRef}
        aria-label={placeholder}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
      />
    );
  });
  return {
    AdaptiveTextInput,
    InlineHeaderView: ({ children }: { children?: React.ReactNode }) => children,
    SheetHeaderView: ({ children }: { children?: React.ReactNode }) => children,
  };
});

vi.mock("@/components/ui/floating", async () => {
  const ReactModule = await import("react");
  const FloatingSurface = ReactModule.forwardRef<
    HTMLDivElement,
    { children?: React.ReactNode; role?: string; tabIndex?: number; testID?: string }
  >(function FloatingSurface({ children, role, tabIndex, testID }, ref) {
    return (
      <div ref={ref} data-testid={testID} role={role} tabIndex={tabIndex}>
        {children}
      </div>
    );
  });
  return { FloatingSurface };
});

vi.mock("@/components/ui/keyboard-dismiss", () => ({
  useDismissKeyboardOnOpen: () => undefined,
}));

vi.mock("@/lib/overlay-root", () => ({
  getOverlayRoot: () => document.body,
  OverlayLayerProvider: ({ children }: { children?: React.ReactNode }) => children,
  useOverlayLayer: () => 100,
  useWebOverlayRegistration: ({
    onKeyDown,
  }: {
    active: boolean;
    layer: number;
    onKeyDown: (event: KeyboardEvent) => boolean;
  }) => {
    const registrationRef = React.useRef<{
      node: HTMLElement;
      handler: (event: Event) => void;
    } | null>(null);
    return (node: HTMLElement | null) => {
      const previous = registrationRef.current;
      if (previous) {
        previous.node.removeEventListener("keydown", previous.handler);
        registrationRef.current = null;
      }
      if (!node) return;
      const handler = (event: Event) => {
        if (event instanceof KeyboardEvent) onKeyDown(event);
      };
      node.addEventListener("keydown", handler);
      registrationRef.current = { node, handler };
    };
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

type Environment = "development" | "production" | "staging";

const environmentOptions: SelectFieldOption<Environment>[] = [
  {
    id: "development",
    value: "development",
    label: "Development",
    description: "Local development environment",
    testID: "option-development",
  },
  {
    id: "production",
    value: "production",
    label: "Production",
    description: "Live production environment",
    testID: "option-production",
  },
  {
    id: "staging",
    value: "staging",
    label: "Staging",
    description: "Pre-release environment",
    testID: "option-staging",
  },
];

function setText(input: HTMLElement, value: string): void {
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("SelectField search did not render an input");
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (!setter) {
    throw new Error("HTML input value setter is unavailable");
  }
  setter.call(input, value);
  fireEvent.input(input, { bubbles: true, data: value });
}

function SelectHarness({
  changes,
}: {
  changes: Array<{ value: Environment; display: SelectFieldDisplay }>;
}) {
  const [value, setValue] = useState<Environment | null>(null);
  const [selectedDisplay, setSelectedDisplay] = useState<SelectFieldDisplay | null>(null);
  const handleChange = useCallback(
    (nextValue: Environment, nextDisplay: SelectFieldDisplay) => {
      changes.push({ value: nextValue, display: nextDisplay });
      setValue(nextValue);
      setSelectedDisplay(nextDisplay);
    },
    [changes],
  );

  return (
    <SelectField
      label="Environment"
      value={value}
      selectedDisplay={selectedDisplay}
      options={environmentOptions}
      onChange={handleChange}
      placeholder="Choose an environment"
      emptyText="No environments found"
      searchable
      searchPlaceholder="Filter environments"
      testID="environment-field"
      triggerTestID="environment-trigger"
    />
  );
}

function DisabledOptionHarness({ changes }: { changes: Environment[] }) {
  const [value, setValue] = useState<Environment | null>(null);
  const [selectedDisplay, setSelectedDisplay] = useState<SelectFieldDisplay | null>(null);
  const handleChange = useCallback(
    (nextValue: Environment, nextDisplay: SelectFieldDisplay) => {
      changes.push(nextValue);
      setValue(nextValue);
      setSelectedDisplay(nextDisplay);
    },
    [changes],
  );
  const renderOption = useCallback(
    ({
      option,
      selected,
      active,
      onPress,
    }: {
      option: SelectFieldOption<Environment>;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => (
      <ComboboxItem
        testID={option.id === "production" ? "disabled-production" : option.testID}
        label={option.label}
        description={option.description}
        selected={selected}
        active={active}
        disabled={option.id === "production"}
        onPress={onPress}
      />
    ),
    [],
  );

  return (
    <SelectField
      label="Environment"
      value={value}
      selectedDisplay={selectedDisplay}
      options={environmentOptions}
      onChange={handleChange}
      placeholder="Choose an environment"
      emptyText="No environments found"
      searchable={false}
      renderOption={renderOption}
      triggerTestID="environment-trigger"
    />
  );
}

function FailureHarness({
  attempts,
}: {
  attempts: Array<{ value: Environment; display: SelectFieldDisplay }>;
}) {
  const [value, setValue] = useState<Environment>("development");
  const [selectedDisplay, setSelectedDisplay] = useState<SelectFieldDisplay>({
    label: "Development",
    description: "Local development environment",
  });
  const [error, setError] = useState<string | null>(null);
  const handleChange = useCallback(
    (nextValue: Environment, nextDisplay: SelectFieldDisplay) => {
      attempts.push({ value: nextValue, display: nextDisplay });
      if (nextValue === "production") {
        setError("Could not save environment. Try again.");
        return;
      }
      setError(null);
      setValue(nextValue);
      setSelectedDisplay(nextDisplay);
    },
    [attempts],
  );

  return (
    <SelectField
      label="Environment"
      value={value}
      selectedDisplay={selectedDisplay}
      options={environmentOptions}
      onChange={handleChange}
      placeholder="Choose an environment"
      emptyText="No environments found"
      error={error}
      testID="environment-field"
      triggerTestID="environment-trigger"
    />
  );
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  Object.defineProperty(HTMLElement.prototype, "measureInWindow", {
    configurable: true,
    value(callback: (x: number, y: number, width: number, height: number) => void) {
      callback(24, 80, 240, 36);
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SelectField interaction flows", () => {
  it("filters options from real text input and publishes the selected value and display", () => {
    const changes: Array<{ value: Environment; display: SelectFieldDisplay }> = [];
    render(<SelectHarness changes={changes} />);

    fireEvent.click(screen.getByTestId("environment-trigger"));
    const searchInput = screen.getByPlaceholderText("Filter environments");
    setText(searchInput, "prod");

    expect(screen.getByTestId("option-production")).not.toBeNull();
    expect(screen.queryByTestId("option-development")).toBeNull();
    expect(screen.queryByTestId("option-staging")).toBeNull();

    fireEvent.click(screen.getByTestId("option-production"));

    expect(changes).toEqual([
      {
        value: "production",
        display: {
          label: "Production",
          description: "Live production environment",
        },
      },
    ]);
    expect(screen.getByRole("button", { name: "Environment (Production)" })).not.toBeNull();
    expect(screen.queryByTestId("combobox-desktop-container")).toBeNull();
  });

  it("does not select a disabled custom-rendered option but still selects an enabled option", () => {
    const changes: Environment[] = [];
    render(<DisabledOptionHarness changes={changes} />);

    fireEvent.click(screen.getByTestId("environment-trigger"));
    fireEvent.click(screen.getByTestId("disabled-production"));

    expect(changes).toEqual([]);
    expect(screen.getByTestId("combobox-desktop-container")).not.toBeNull();

    fireEvent.click(screen.getByTestId("option-staging"));

    expect(changes).toEqual(["staging"]);
    expect(screen.getByRole("button", { name: "Environment (Staging)" })).not.toBeNull();
    expect(screen.queryByTestId("combobox-desktop-container")).toBeNull();
  });

  it("uses ArrowDown and ArrowUp navigation before selecting with Enter", () => {
    const changes: Array<{ value: Environment; display: SelectFieldDisplay }> = [];
    render(<SelectHarness changes={changes} />);

    fireEvent.click(screen.getByTestId("environment-trigger"));
    const dialog = screen.getByTestId("combobox-desktop-container");
    fireEvent.keyDown(dialog, { key: "ArrowDown" });
    fireEvent.keyDown(dialog, { key: "ArrowDown" });
    fireEvent.keyDown(dialog, { key: "ArrowUp" });
    fireEvent.keyDown(dialog, { key: "Enter" });

    expect(changes).toEqual([
      {
        value: "production",
        display: {
          label: "Production",
          description: "Live production environment",
        },
      },
    ]);
    expect(screen.getByRole("button", { name: "Environment (Production)" })).not.toBeNull();
  });

  it("closes on Escape and restores an empty search on the next open", () => {
    const changes: Array<{ value: Environment; display: SelectFieldDisplay }> = [];
    render(<SelectHarness changes={changes} />);

    fireEvent.click(screen.getByTestId("environment-trigger"));
    setText(screen.getByPlaceholderText("Filter environments"), "prod");
    expect(screen.getByTestId("option-production")).not.toBeNull();

    fireEvent.keyDown(screen.getByTestId("combobox-desktop-container"), { key: "Escape" });

    expect(screen.queryByTestId("combobox-desktop-container")).toBeNull();

    fireEvent.click(screen.getByTestId("environment-trigger"));
    const reopenedSearch = screen.getByPlaceholderText("Filter environments");
    expect(reopenedSearch).toHaveProperty("value", "");
    expect(screen.getByTestId("option-development")).not.toBeNull();
    expect(screen.getByTestId("option-production")).not.toBeNull();
    expect(screen.getByTestId("option-staging")).not.toBeNull();
  });

  it("renders a callback failure in the field and recovers on a successful retry", () => {
    const attempts: Array<{ value: Environment; display: SelectFieldDisplay }> = [];
    render(<FailureHarness attempts={attempts} />);

    fireEvent.click(screen.getByTestId("environment-trigger"));
    fireEvent.click(screen.getByTestId("option-production"));

    expect(attempts).toEqual([
      {
        value: "production",
        display: {
          label: "Production",
          description: "Live production environment",
        },
      },
    ]);
    expect(screen.getByText("Could not save environment. Try again.")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Environment (Development)" })).not.toBeNull();

    fireEvent.click(screen.getByTestId("environment-trigger"));
    fireEvent.click(screen.getByTestId("option-development"));

    expect(attempts).toHaveLength(2);
    expect(screen.queryByText("Could not save environment. Try again.")).toBeNull();
    expect(screen.getByRole("button", { name: "Environment (Development)" })).not.toBeNull();
  });
});
