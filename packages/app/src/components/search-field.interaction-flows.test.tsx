/** @vitest-environment jsdom */
import React, { useCallback, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchField } from "@/components/ui/search-field";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function SearchHarness({ changes }: { changes: string[] }) {
  const [value, setValue] = useState("");
  const handleChangeText = useCallback(
    (nextValue: string) => {
      changes.push(nextValue);
      setValue(nextValue);
    },
    [changes],
  );
  return (
    <SearchField
      value={value}
      onChangeText={handleChangeText}
      placeholder="Filter files"
      accessibilityLabel="Filter files"
      clearAccessibilityLabel="Clear file filter"
      testID="file-search-input"
      clearTestID="clear-file-search"
    />
  );
}

function setText(element: HTMLElement, value: string): void {
  if (element instanceof HTMLInputElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!setter) throw new Error("HTML input value setter is unavailable");
    setter.call(element, value);
  } else if (element instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    if (!setter) throw new Error("HTML textarea value setter is unavailable");
    setter.call(element, value);
  } else {
    throw new Error("Search field did not render a text input");
  }
  fireEvent.input(element, { bubbles: true, data: value });
}

describe("search field editing", () => {
  it("starts with an accessible textbox and no clear action for an empty query", () => {
    render(<SearchHarness changes={[]} />);

    const input = screen.getByRole("textbox", { name: "Filter files" });
    expect(input.getAttribute("placeholder")).toBe("Filter files");
    expect(screen.queryByTestId("clear-file-search")).toBeNull();
  });

  it("publishes typed text and reveals the clear action", () => {
    const changes: string[] = [];
    render(<SearchHarness changes={changes} />);
    const input = screen.getByRole("textbox", { name: "Filter files" });

    setText(input, "src/components");

    expect(changes).toEqual(["src/components"]);
    expect(screen.getByTestId("clear-file-search")).not.toBeNull();
  });

  it("clears both the native editing surface and the visible query", () => {
    const changes: string[] = [];
    render(<SearchHarness changes={changes} />);
    const input = screen.getByRole("textbox", { name: "Filter files" });
    setText(input, "old query");

    fireEvent.click(screen.getByRole("button", { name: "Clear file filter" }));

    expect(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement).toBe(true);
    if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
      expect(input.value).toBe("");
    }
    expect(changes).toEqual(["old query", ""]);
    expect(screen.queryByTestId("clear-file-search")).toBeNull();
  });
});
