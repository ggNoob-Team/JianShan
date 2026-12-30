/** @vitest-environment jsdom */
import React, { useCallback, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchField } from "./search-field";
import { EditingTextInput } from "./text-input/text-input.web";

/**
 * Keep user-facing actions in one place. The repository does not ship
 * @testing-library/user-event, so this jsdom adapter emits the same focus,
 * keyboard, and input sequence without changing package dependencies.
 */
const userEvent = {
  setup() {
    return {
      async click(element: HTMLElement): Promise<void> {
        element.focus();
        fireEvent.click(element);
      },
      async keyboard(element: HTMLElement, key: string): Promise<void> {
        element.focus();
        fireEvent.keyDown(element, { key });
        fireEvent.keyUp(element, { key });
      },
      async type(element: HTMLInputElement, text: string): Promise<void> {
        element.focus();
        for (const character of text) {
          if (element.disabled || element.readOnly) continue;
          const value = `${element.value}${character}`;
          fireEvent.keyDown(element, { key: character });
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
          if (!setter) throw new Error("HTML input value setter is unavailable");
          setter.call(element, value);
          fireEvent.input(element, { bubbles: true, data: character });
          fireEvent.keyUp(element, { key: character });
        }
      },
    };
  },
};

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

interface SearchResultsHarnessProps {
  changes: string[];
  initialValue?: string;
  onChangeFailure?: (value: string) => void;
}

function getInput(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("Expected a native HTML input");
  }
  return element;
}

function SearchResultsHarness({
  changes,
  initialValue = "",
  onChangeFailure,
}: SearchResultsHarnessProps) {
  const [query, setQuery] = useState(initialValue);
  const [changeFailures, setChangeFailures] = useState(0);
  const files = ["README.md", "src/components/search-field.tsx", "src/screens/sessions.tsx"];
  const handleChangeText = useCallback(
    (nextQuery: string) => {
      changes.push(nextQuery);
      try {
        onChangeFailure?.(nextQuery);
        setQuery(nextQuery);
      } catch {
        setChangeFailures((count) => count + 1);
      }
    },
    [changes, onChangeFailure],
  );

  const normalizedQuery = query.trim().toLowerCase();
  const visibleFiles = files.filter((file) => file.toLowerCase().includes(normalizedQuery));

  return (
    <>
      <SearchField
        value={query}
        onChangeText={handleChangeText}
        placeholder="Filter files"
        clearAccessibilityLabel="Clear file filter"
        testID="file-search-input"
        clearTestID="clear-file-search"
      />
      <ul aria-label="Filtered files">
        {visibleFiles.map((file) => (
          <li key={file}>{file}</li>
        ))}
      </ul>
      <output aria-label="Change failures">{changeFailures}</output>
    </>
  );
}

describe("SearchField jsdom user flows", () => {
  it("filters visible rows one character at a time and exposes the controlled query", async () => {
    const changes: string[] = [];
    const user = userEvent.setup();
    render(<SearchResultsHarness changes={changes} />);

    const input = getInput(screen.getByRole("textbox", { name: "Filter files" }));
    await user.type(input, "screen");

    expect(input.value).toBe("screen");
    expect(changes).toEqual(["s", "sc", "scr", "scre", "scree", "screen"]);
    expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "src/screens/sessions.tsx",
    ]);
    expect(screen.queryByTestId("clear-file-search")).not.toBeNull();
  });

  it("closes the clear affordance at the empty boundary and restores it after another query", async () => {
    const changes: string[] = [];
    const user = userEvent.setup();
    render(<SearchResultsHarness changes={changes} initialValue="old" />);

    const input = getInput(screen.getByRole("textbox", { name: "Filter files" }));
    expect(input.value).toBe("old");
    expect(screen.queryByTestId("clear-file-search")).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Clear file filter" }));

    expect(input.value).toBe("");
    expect(changes).toEqual([""]);
    expect(screen.queryByTestId("clear-file-search")).toBeNull();
    expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "README.md",
      "src/components/search-field.tsx",
      "src/screens/sessions.tsx",
    ]);

    await user.type(input, "src/");

    expect(input.value).toBe("src/");
    expect(changes).toEqual(["", "s", "sr", "src", "src/"]);
    expect(screen.queryByTestId("clear-file-search")).not.toBeNull();
    expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "src/components/search-field.tsx",
      "src/screens/sessions.tsx",
    ]);
  });

  it("does not invent a visible query when the change callback fails", async () => {
    const callbackError = new Error("search filter failed");
    const changes: string[] = [];
    const user = userEvent.setup();
    const failChange = vi.fn(() => {
      throw callbackError;
    });
    render(<SearchResultsHarness changes={changes} onChangeFailure={failChange} />);

    const input = getInput(screen.getByRole("textbox", { name: "Filter files" }));

    await user.type(input, "x");

    expect(failChange).toHaveBeenCalledWith("x");
    expect(changes).toEqual(["x"]);
    expect(input.value).toBe("x");
    expect(screen.getByLabelText("Change failures").textContent).toBe("1");
    expect(screen.getByTestId("clear-file-search")).not.toBeNull();
    expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "README.md",
      "src/components/search-field.tsx",
      "src/screens/sessions.tsx",
    ]);
  });
});

describe("EditingTextInput boundaries used by SearchField", () => {
  it("rejects typing for disabled and read-only fields without invoking change callbacks", async () => {
    const changes: string[] = [];
    const user = userEvent.setup();
    const onDisabledChange = vi.fn((value: string) => changes.push(`disabled:${value}`));
    const onReadonlyChange = vi.fn((value: string) => changes.push(`readonly:${value}`));
    render(
      <>
        <EditingTextInput
          testID="disabled-input"
          initialValue="disabled seed"
          editable={false}
          onChangeText={onDisabledChange}
        />
        <EditingTextInput
          testID="readonly-input"
          initialValue="readonly seed"
          readOnly
          onChangeText={onReadonlyChange}
        />
      </>,
    );

    const disabledInput = getInput(screen.getByTestId("disabled-input"));
    const readonlyInput = getInput(screen.getByTestId("readonly-input"));
    expect(disabledInput.readOnly).toBe(true);
    expect(readonlyInput.readOnly).toBe(true);

    await user.type(disabledInput, "x");
    await user.type(readonlyInput, "x");

    expect(disabledInput.value).toBe("disabled seed");
    expect(readonlyInput.value).toBe("readonly seed");
    expect(changes).toEqual([]);
  });

  it("submits on Enter while keeping Escape a non-submitting keyboard boundary", async () => {
    const pressedKeys: string[] = [];
    const submitted: string[] = [];
    const user = userEvent.setup();
    const onKeyPress = vi.fn((event: { nativeEvent: { key: string } }) => {
      pressedKeys.push(event.nativeEvent.key);
    });
    const onSubmitEditing = vi.fn(() => submitted.push("query"));
    render(
      <EditingTextInput
        testID="keyboard-input"
        initialValue="query"
        returnKeyType="search"
        blurOnSubmit={false}
        onKeyPress={onKeyPress}
        onSubmitEditing={onSubmitEditing}
      />,
    );

    const input = getInput(screen.getByTestId("keyboard-input"));
    await user.keyboard(input, "Escape");
    await user.keyboard(input, "Enter");

    expect(pressedKeys).toEqual(["Escape", "Enter"]);
    expect(submitted).toEqual(["query"]);
    expect(input.value).toBe("query");
    expect(document.activeElement).toBe(input);
  });
});
