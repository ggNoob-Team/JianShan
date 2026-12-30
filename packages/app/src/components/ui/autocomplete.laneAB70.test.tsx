// @vitest-environment jsdom

import React, {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const ReactModule = await import("react");

  const toTestId = (testID: unknown) =>
    typeof testID === "string" ? { "data-testid": testID } : undefined;

  function View({ children, testID }: { children?: ReactNode; testID?: string }) {
    return ReactModule.createElement("div", toTestId(testID), children);
  }

  function Text({ children, testID }: { children?: ReactNode; testID?: string }) {
    return ReactModule.createElement("span", toTestId(testID), children);
  }

  function Pressable({
    children,
    onPress,
    testID,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    testID?: string;
  }) {
    return ReactModule.createElement(
      "button",
      { ...toTestId(testID), onClick: onPress, type: "button" },
      children,
    );
  }

  const FlatList = <T,>({
    data,
    renderItem,
  }: {
    data: readonly T[];
    renderItem: (input: { item: T; index: number }) => ReactNode;
  }) =>
    ReactModule.createElement(
      "div",
      null,
      data.map((item, index) => renderItem({ item, index })),
    );

  const ScrollView = forwardRef<
    HTMLDivElement,
    { children?: ReactNode; onScroll?: () => void; testID?: string }
  >(({ children, testID }, ref) => {
    useImperativeHandle(
      ref,
      () =>
        Object.assign(document.createElement("div"), {
          scrollTo: vi.fn(),
          scrollToEnd: vi.fn(),
        }),
      [],
    );
    return ReactModule.createElement("div", toTestId(testID), children);
  });

  return {
    ActivityIndicator: () =>
      ReactModule.createElement("span", { "data-testid": "activity-indicator" }),
    Dimensions: {
      get: () => ({ width: 1024, height: 768 }),
      addEventListener: () => ({ remove: () => undefined }),
    },
    FlatList,
    Platform: {
      OS: "web",
      select: (values: Record<string, unknown>) => values.web ?? values.default,
    },
    Pressable,
    ScrollView,
    Text,
    View,
    useWindowDimensions: () => ({ width: 1024, height: 768, scale: 1, fontScale: 1 }),
  };
});

vi.mock("lucide-react-native/icons/archive", () => ({
  default: () => <span data-icon="archive" />,
}));
vi.mock("lucide-react-native/icons/circle-alert", () => ({
  default: () => <span data-icon="circle-alert" />,
}));
vi.mock("lucide-react-native/icons/file", () => ({ default: () => <span data-icon="file" /> }));
vi.mock("lucide-react-native/icons/folder", () => ({ default: () => <span data-icon="folder" /> }));
vi.mock("lucide-react-native/icons/puzzle", () => ({ default: () => <span data-icon="puzzle" /> }));
vi.mock("lucide-react-native/icons/rotate-cw", () => ({
  default: () => <span data-icon="rotate-cw" />,
}));
vi.mock("lucide-react-native/icons/sparkles", () => ({
  default: () => <span data-icon="sparkles" />,
}));
vi.mock("lucide-react-native/icons/square-pen", () => ({
  default: () => <span data-icon="square-pen" />,
}));
vi.mock("lucide-react-native/icons/square-slash", () => ({
  default: () => <span data-icon="square-slash" />,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      key === "common.states.loading" ? "Loading suggestions" : "No suggestions",
  }),
}));

import { Autocomplete, type AutocompleteOption } from "./autocomplete";
import {
  getAutocompleteFallbackIndex,
  getAutocompleteNextIndex,
  orderAutocompleteOptions,
} from "./autocomplete-utils";

function readInputValue(element: HTMLElement): string {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("Expected the filter control to be an input");
  }
  return element.value;
}

const OPTIONS: readonly AutocompleteOption[] = [
  {
    id: "deploy",
    label: "⚡ Deploy",
    description: "Publish current build",
    icon: "command",
  },
  {
    id: "restart",
    label: "Restart",
    description: "Restart local daemon",
    icon: "command",
  },
  {
    id: "readme",
    label: "README.md ⚡",
    description: "Project documentation",
    icon: "file",
  },
];

interface HarnessProps {
  initialStatus?: "ready" | "loading" | "error";
  initialQuery?: string;
  onSelected: (option: AutocompleteOption) => void;
}

function AutocompleteHarness({
  initialStatus = "ready",
  initialQuery = "",
  onSelected,
}: HarnessProps) {
  const [query, setQuery] = useState(initialQuery);
  const [open, setOpen] = useState(true);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [status, setStatus] = useState(initialStatus);
  const filteredOptions = OPTIONS.filter((option) =>
    option.label.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  const boundedIndex = filteredOptions.length === 0 ? -1 : selectedIndex % filteredOptions.length;
  const selectedOption = boundedIndex >= 0 ? filteredOptions[boundedIndex] : undefined;

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (status !== "ready" || filteredOptions.length === 0) {
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setSelectedIndex(
          getAutocompleteNextIndex({
            currentIndex: boundedIndex,
            itemCount: filteredOptions.length,
            key: event.key,
          }),
        );
      }
      if (event.key === "Enter" && selectedOption) {
        event.preventDefault();
        onSelected(selectedOption);
        setOpen(false);
        setQuery("");
        setSelectedIndex(0);
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      }
    },
    [boundedIndex, filteredOptions.length, onSelected, selectedOption, status],
  );

  const handleSelect = useCallback(
    (option: AutocompleteOption) => {
      onSelected(option);
      setOpen(false);
      setQuery("");
      setSelectedIndex(0);
    },
    [onSelected],
  );
  const handleFocus = useCallback(() => setOpen(true), []);
  const handleChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    setQuery(event.target.value);
    setSelectedIndex(0);
    setOpen(true);
  }, []);
  const handleClose = useCallback(() => setOpen(false), []);
  const handleRetry = useCallback(() => setStatus("ready"), []);

  const autocompleteStatus = useMemo(() => {
    if (status === "loading") return { kind: "loading" as const, message: "Loading suggestions" };
    if (status === "error") return { kind: "error" as const, title: "Suggestion service failed" };
    return null;
  }, [status]);

  return (
    <div>
      <label htmlFor="autocomplete-filter">Filter commands</label>
      <input
        id="autocomplete-filter"
        value={query}
        onFocus={handleFocus}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
      />
      <button type="button" onClick={handleClose}>
        Close suggestions
      </button>
      {status === "error" ? (
        <button type="button" onClick={handleRetry}>
          Retry suggestions
        </button>
      ) : null}
      {open ? (
        <Autocomplete
          options={filteredOptions}
          selectedIndex={boundedIndex}
          onSelect={handleSelect}
          status={autocompleteStatus}
        />
      ) : null}
      <output aria-label="Highlighted suggestion">
        {selectedOption?.label ?? "No highlighted suggestion"}
      </output>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Autocomplete", () => {
  it("filters suggestions from user input and selects the visible result", () => {
    const onSelected = vi.fn();
    render(<AutocompleteHarness onSelected={onSelected} />);
    const input = screen.getByRole("textbox", { name: "Filter commands" });

    fireEvent.change(input, { target: { value: "restart" } });

    expect(
      screen.getByRole("button", { name: "Restart Restart local daemon" }).textContent,
    ).toContain("Restart");
    expect(screen.queryByRole("button", { name: /Deploy Publish current build/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /README\.md, Project documentation/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Restart Restart local daemon" }).textContent,
    ).toContain("Restart");

    fireEvent.click(screen.getByRole("button", { name: "Restart Restart local daemon" }));

    expect(onSelected).toHaveBeenCalledTimes(1);
    expect(onSelected).toHaveBeenCalledWith(OPTIONS[1]);
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();
    expect(readInputValue(input)).toBe("");
  });

  it("navigates with ArrowDown and ArrowUp, wraps, and commits with Enter", () => {
    const onSelected = vi.fn();
    render(<AutocompleteHarness onSelected={onSelected} />);
    const input = screen.getByRole("textbox", { name: "Filter commands" });

    expect(
      screen.getByRole("button", { name: /Deploy Publish current build/ }).textContent,
    ).toContain("Deploy");
    expect(screen.getByLabelText("Highlighted suggestion").textContent).toContain("Deploy");

    fireEvent.keyDown(input, { key: "ArrowDown" });

    expect(screen.getByLabelText("Highlighted suggestion").textContent).toContain("Restart");

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(screen.getByLabelText("Highlighted suggestion").textContent).toContain("Deploy");

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(screen.getByLabelText("Highlighted suggestion").textContent).toContain("README.md");

    fireEvent.keyDown(input, { key: "Enter" });

    expect(onSelected).toHaveBeenCalledTimes(1);
    expect(onSelected).toHaveBeenCalledWith(OPTIONS[2]);
    expect(screen.queryByRole("button", { name: /README\.md, Project documentation/ })).toBeNull();
  });

  it("keeps rows unavailable while loading, so a disabled action cannot select", () => {
    const onSelected = vi.fn();
    render(<AutocompleteHarness initialStatus="loading" onSelected={onSelected} />);
    const input = screen.getByRole("textbox", { name: "Filter commands" });

    expect(screen.getByText("Loading suggestions").textContent).toBe("Loading suggestions");
    expect(screen.queryByRole("button", { name: /Deploy Publish current build/ })).toBeNull();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onSelected).not.toHaveBeenCalled();
    expect(screen.getByText("Loading suggestions").textContent).toBe("Loading suggestions");
  });

  it("keeps a visible failure until retry, then restores the suggestions", () => {
    const onSelected = vi.fn();
    render(<AutocompleteHarness initialStatus="error" onSelected={onSelected} />);

    expect(screen.getByText("Suggestion service failed").textContent).toBe(
      "Suggestion service failed",
    );
    expect(screen.queryByRole("button", { name: /Deploy Publish current build/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry suggestions" }));

    expect(screen.queryByText("Error: Suggestion service failed")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Deploy Publish current build/ }).textContent,
    ).toContain("Deploy");
    expect(screen.queryByRole("button", { name: "Retry suggestions" })).toBeNull();
    expect(onSelected).not.toHaveBeenCalled();
  });

  it("closes after selection and restores the full list when the input is focused again", () => {
    const onSelected = vi.fn();
    render(<AutocompleteHarness onSelected={onSelected} />);
    const input = screen.getByRole("textbox", { name: "Filter commands" });

    fireEvent.change(input, { target: { value: "read" } });
    const readmeButton = screen.getByText("README.md").closest("button");
    if (!readmeButton) throw new Error("Expected README suggestion button");
    fireEvent.click(readmeButton);

    expect(screen.queryByText("README.md")).toBeNull();
    expect(readInputValue(input)).toBe("");
    expect(onSelected).toHaveBeenCalledWith(OPTIONS[2]);

    fireEvent.focus(input);

    expect(
      screen.getByRole("button", { name: /Deploy Publish current build/ }).textContent,
    ).toContain("Deploy");
    expect(
      screen.getByRole("button", { name: "Restart Restart local daemon" }).textContent,
    ).toContain("Restart");
    expect(screen.getByText("README.md")).not.toBeNull();
    expect(readInputValue(input)).toBe("");
  });
});

describe("autocomplete utility model", () => {
  it("orders above-input results nearest-first and chooses matching fallback indices", () => {
    expect(orderAutocompleteOptions(OPTIONS).map((option) => option.id)).toEqual([
      "readme",
      "restart",
      "deploy",
    ]);
    expect(orderAutocompleteOptions(OPTIONS, "below-input").map((option) => option.id)).toEqual([
      "deploy",
      "restart",
      "readme",
    ]);
    expect(getAutocompleteFallbackIndex(OPTIONS.length)).toBe(OPTIONS.length - 1);
    expect(getAutocompleteFallbackIndex(OPTIONS.length, "below-input")).toBe(0);
    expect(getAutocompleteFallbackIndex(0)).toBe(-1);
  });

  it("wraps keyboard movement and returns no active item for an empty result set", () => {
    expect(
      getAutocompleteNextIndex({ currentIndex: -1, itemCount: OPTIONS.length, key: "ArrowDown" }),
    ).toBe(0);
    expect(
      getAutocompleteNextIndex({ currentIndex: -1, itemCount: OPTIONS.length, key: "ArrowUp" }),
    ).toBe(OPTIONS.length - 1);
    expect(
      getAutocompleteNextIndex({
        currentIndex: OPTIONS.length - 1,
        itemCount: OPTIONS.length,
        key: "ArrowDown",
      }),
    ).toBe(0);
    expect(getAutocompleteNextIndex({ currentIndex: 0, itemCount: 0, key: "ArrowUp" })).toBe(-1);
  });
});
