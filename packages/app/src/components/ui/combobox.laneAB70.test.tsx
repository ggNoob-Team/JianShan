// @vitest-environment jsdom
import React, { useCallback, useRef, useState } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Combobox, ComboboxItem, type ComboboxOption } from "./combobox";
import { Pressable, View } from "react-native";

interface DomProps {
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: { disabled?: boolean };
  children?: React.ReactNode;
  disabled?: boolean;
  onBlur?: React.FocusEventHandler<HTMLElement>;
  onClick?: React.MouseEventHandler<HTMLElement>;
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
    return (
      <div
        ref={ref}
        aria-label={accessibilityLabel}
        data-testid={testID}
        role={role ?? accessibilityRole}
        tabIndex={tabIndex}
      >
        {children}
      </div>
    );
  });

  const DomPressable = ReactModule.forwardRef<HTMLButtonElement, DomProps>(function DomPressable(
    {
      accessibilityLabel,
      accessibilityRole,
      accessibilityState,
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
    return (
      <button
        ref={ref}
        aria-disabled={accessibilityState?.disabled}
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
        {children}
      </button>
    );
  });

  const DomScrollView = ReactModule.forwardRef<HTMLDivElement, DomProps>(function DomScrollView(
    { children, testID },
    ref,
  ) {
    ReactModule.useImperativeHandle(ref, () =>
      Object.assign(document.createElement("div"), { scrollToEnd: () => undefined }),
    );
    return <div data-testid={testID}>{children}</div>;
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

interface TextInputHandle {
  focus: () => void;
}

interface AdaptiveTextInputProps {
  onChangeText?: (text: string) => void;
  onSubmitEditing?: () => void;
  placeholder?: string;
  resetKey?: string | number;
}

vi.mock("@/components/adaptive-modal-sheet", async () => {
  const ReactModule = await import("react");
  const AdaptiveTextInput = ReactModule.forwardRef<TextInputHandle, AdaptiveTextInputProps>(
    function AdaptiveTextInput({ onChangeText, onSubmitEditing, placeholder, resetKey }, ref) {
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
          key={resetKey}
          ref={inputRef}
          aria-label={placeholder}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
        />
      );
    },
  );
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
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

interface HarnessProps {
  disableBeta?: boolean;
  initialValue?: string;
  onOpenChange?: (open: boolean) => void;
  onSelect: (id: string) => void;
  options: ComboboxOption[];
}

function ComboboxHarness({
  disableBeta = true,
  initialValue = "alpha",
  onOpenChange,
  onSelect,
  options,
}: HarnessProps): React.ReactElement {
  const anchorRef = useRef<View | null>(null);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(initialValue);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [onOpenChange],
  );
  const handleOpenPress = useCallback(() => handleOpenChange(true), [handleOpenChange]);
  const handleSelect = useCallback(
    (id: string) => {
      setValue(id);
      onSelect(id);
    },
    [onSelect],
  );
  const renderOption = useCallback(
    ({
      active,
      onPress,
      option,
      selected,
    }: {
      active: boolean;
      onPress: () => void;
      option: ComboboxOption;
      selected: boolean;
    }) => (
      <ComboboxItem
        active={active}
        disabled={disableBeta && option.id === "beta"}
        label={option.label}
        onPress={onPress}
        selected={selected}
        testID={`option-${option.id}-${active ? "active" : "inactive"}`}
      />
    ),
    [disableBeta],
  );

  return (
    <>
      <View ref={anchorRef} testID="combobox-anchor" />
      <Pressable onPress={handleOpenPress} testID="open-combobox">
        <span>Open</span>
      </Pressable>
      <Combobox
        anchorRef={anchorRef}
        emptyText="No options found"
        onOpenChange={handleOpenChange}
        onSelect={handleSelect}
        open={open}
        options={options}
        placeholder="Search options"
        renderOption={renderOption}
        searchable
        searchPlaceholder="Search options"
        value={value}
      />
    </>
  );
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  Object.defineProperty(HTMLElement.prototype, "measureInWindow", {
    configurable: true,
    value(callback: (x: number, y: number, width: number, height: number) => void) {
      callback(24, 80, 240, 36);
    },
  });

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
  }
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

const options: ComboboxOption[] = [
  { id: "alpha", label: "Alpha" },
  { id: "beta", label: "Beta" },
  { id: "gamma", label: "Gamma" },
];

function renderHarness(
  onSelect: (id: string) => void,
  onOpenChange?: (open: boolean) => void,
  disableBeta = true,
): void {
  act(() => {
    root?.render(
      <ComboboxHarness
        disableBeta={disableBeta}
        onOpenChange={onOpenChange}
        onSelect={onSelect}
        options={options}
      />,
    );
  });
}

function getByTestId(testID: string): HTMLElement {
  const element = document.body.querySelector(`[data-testid="${testID}"]`);
  if (!(element instanceof HTMLElement)) {
    throw new Error(`Expected element with testID ${testID}`);
  }
  return element;
}

function getDialog(): HTMLElement {
  const element = document.body.querySelector('[data-testid="combobox-desktop-container"]');
  if (!(element instanceof HTMLElement)) throw new Error("Expected the combobox dialog");
  return element;
}

function getOptionLabels(): string[] {
  return Array.from(document.body.querySelectorAll('[role="option"][aria-label]')).map(
    (element) => {
      const label = element.getAttribute("aria-label");
      if (label === null) throw new Error("Expected every option to have a label");
      return label;
    },
  );
}

function getOption(label: string): HTMLButtonElement {
  const element = document.body.querySelector(`[role="option"][aria-label="${label}"]`);
  if (!(element instanceof HTMLButtonElement)) throw new Error(`Expected option ${label}`);
  return element;
}

function typeSearch(value: string): void {
  const input = document.body.querySelector('input[placeholder="Search options"]');
  if (!(input instanceof HTMLInputElement)) throw new Error("Expected the search input");
  fireEvent.change(input, { target: { value } });
}

function press(element: HTMLElement): void {
  act(() => {
    element.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
}

function pressKey(element: HTMLElement, key: string): KeyboardEvent {
  const event = new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key });
  act(() => element.dispatchEvent(event));
  return event;
}

describe("Combobox", () => {
  it("filters through the search input, selects an option, closes, and restores the query on reopen", () => {
    const onSelect = vi.fn<(id: string) => void>();

    renderHarness(onSelect);
    press(getByTestId("open-combobox"));

    expect(getOptionLabels()).toEqual(["Alpha", "Beta", "Gamma"]);

    typeSearch("gam");
    expect(getOptionLabels()).toEqual(["Gamma"]);

    press(getOption("Gamma"));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("gamma");
    expect(document.body.querySelector('[data-testid="combobox-desktop-container"]')).toBeNull();

    press(getByTestId("open-combobox"));

    const input = document.body.querySelector('input[placeholder="Search options"]');
    if (!(input instanceof HTMLInputElement))
      throw new Error("Expected the search input after reopen");
    expect(input.value).toBe("");
    expect(getOptionLabels()).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  it("keeps disabled rendered options inert while enabled options remain selectable", () => {
    const onSelect = vi.fn<(id: string) => void>();

    renderHarness(onSelect);
    press(getByTestId("open-combobox"));

    const disabledOption = getOption("Beta");
    expect(disabledOption.disabled).toBe(true);
    press(disabledOption);
    expect(onSelect).not.toHaveBeenCalled();

    press(getOption("Alpha"));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("alpha");
  });

  it("moves the active option with arrow keys, selects with Enter, and recovers from an empty search", () => {
    const onSelect = vi.fn<(id: string) => void>();

    renderHarness(onSelect, undefined, false);
    press(getByTestId("open-combobox"));

    const dialog = getDialog();
    expect(getByTestId("option-alpha-active")).not.toBeNull();

    const down = pressKey(dialog, "ArrowDown");
    expect(down.defaultPrevented).toBe(true);
    expect(getByTestId("option-beta-active")).not.toBeNull();

    const enter = pressKey(dialog, "Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("beta");
    expect(document.body.querySelector('[data-testid="combobox-desktop-container"]')).toBeNull();

    press(getByTestId("open-combobox"));
    typeSearch("does-not-exist");

    expect(getOptionLabels()).toEqual([]);
    expect(screen.getByText("No options found")).not.toBeNull();

    typeSearch("");
    expect(getOptionLabels()).toEqual(["Alpha", "Beta", "Gamma"]);

    const escape = pressKey(getDialog(), "Escape");
    expect(escape.defaultPrevented).toBe(true);
    expect(document.body.querySelector('[data-testid="combobox-desktop-container"]')).toBeNull();
  });
});
