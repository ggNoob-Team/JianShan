/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(cleanup);

vi.mock("@/actions", () => ({
  ActionCover: ({ children }: { children?: React.ReactNode }) => children,
  ActionScope: ({ children }: { children?: React.ReactNode }) => children,
  useActionScope: () => ({ register: () => undefined }),
}));

function renderDropdown(onSelect: () => void = vi.fn()) {
  return render(
    <DropdownMenu>
      <DropdownMenuTrigger testID="dropdown-trigger">Choose a view</DropdownMenuTrigger>
      <DropdownMenuContent testID="dropdown-content">
        <DropdownMenuItem testID="view-list" selected showSelectedCheck>
          List
        </DropdownMenuItem>
        <DropdownMenuItem testID="view-disabled" disabled>
          Disabled view
        </DropdownMenuItem>
        <DropdownMenuItem testID="view-grid" onSelect={onSelect}>
          Grid
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
}

async function openDropdown(): Promise<HTMLElement> {
  const trigger = screen.getByTestId("dropdown-trigger");
  trigger.focus();
  fireEvent.click(trigger);
  await waitFor(() => expect(screen.getByTestId("dropdown-content")).not.toBeNull());
  return trigger;
}

vi.mock("@/keyboard", () => ({
  useOverlayRegistration: ({
    onKeyDown,
  }: {
    onKeyDown: (event: {
      key: string;
      preventDefault: () => void;
      stopPropagation: () => void;
    }) => boolean;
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
          onKeyDown({
            key: event.key,
            preventDefault: () => event.preventDefault(),
            stopPropagation: () => event.stopPropagation(),
          });
        };
        node.addEventListener("keydown", handler);
        registrationRef.current = { node, handler };
      },
      actionScope: null,
    };
  },
}));

describe("DropdownMenu public interaction", () => {
  it("opens from its trigger, selects an enabled item, and reports the closed state", async () => {
    const onSelect = vi.fn();
    renderDropdown(onSelect);

    const trigger = screen.getByTestId("dropdown-trigger");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("dropdown-content")).toBeNull();

    fireEvent.click(trigger);
    await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
    expect(screen.getByTestId("dropdown-content").getAttribute("data-menu-surface")).toBe("true");

    fireEvent.click(screen.getByTestId("view-grid"));

    expect(onSelect).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId("dropdown-content")).toBeNull());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps disabled items inert while exposing selected state", async () => {
    const disabledAction = vi.fn();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger testID="dropdown-trigger">Choose a view</DropdownMenuTrigger>
        <DropdownMenuContent testID="dropdown-content">
          <DropdownMenuItem testID="view-list" selected showSelectedCheck>
            List
          </DropdownMenuItem>
          <DropdownMenuItem testID="view-disabled" disabled onSelect={disabledAction}>
            Disabled view
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    await openDropdown();

    const selected = screen.getByTestId("view-list");
    const disabled = screen.getByTestId("view-disabled");
    expect(selected.getAttribute("aria-checked")).toBe("true");
    expect(selected.getAttribute("data-menu-disabled")).toBe("false");
    expect(disabled.getAttribute("data-menu-disabled")).toBe("true");

    fireEvent.click(disabled);

    expect(disabledAction).not.toHaveBeenCalled();
    expect(screen.getByTestId("dropdown-content")).not.toBeNull();
  });

  it("navigates by keyboard around disabled rows and activates the focused item", async () => {
    const onSelect = vi.fn();
    renderDropdown(onSelect);
    await openDropdown();

    const list = screen.getByTestId("view-list");
    const grid = screen.getByTestId("view-grid");
    list.focus();
    expect(document.activeElement).toBe(list);

    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(screen.getByTestId("view-grid").textContent).toContain("Grid");

    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(screen.getByTestId("view-list").textContent).toContain("List");

    fireEvent.keyDown(list, { key: "End" });
    expect(screen.getByTestId("view-grid").textContent).toContain("Grid");
    fireEvent.keyDown(grid, { key: "Home" });
    expect(screen.getByTestId("view-list").textContent).toContain("List");

    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(grid, { key: "Enter" });

    expect(onSelect).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId("dropdown-content")).toBeNull());
  });

  it("closes on Escape, restores trigger focus, and can reopen at the root", async () => {
    renderDropdown();
    const trigger = await openDropdown();
    const list = screen.getByTestId("view-list");
    list.focus();
    expect(document.activeElement).toBe(list);

    fireEvent.keyDown(list, { key: "Escape" });

    await waitFor(() => expect(screen.queryByTestId("dropdown-content")).toBeNull());
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(trigger);
    await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
    const reopenedList = screen.getByTestId("view-list");
    reopenedList.focus();
    expect(document.activeElement).toBe(reopenedList);
  });

  it("closes before recording an item-action failure", async () => {
    const failures: Error[] = [];
    const failure = vi.fn(() => {
      failures.push(new Error("view persistence failed"));
    });
    render(
      <DropdownMenu>
        <DropdownMenuTrigger testID="dropdown-trigger">Choose a view</DropdownMenuTrigger>
        <DropdownMenuContent testID="dropdown-content">
          <DropdownMenuItem testID="view-failing" onSelect={failure}>
            Save view
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const trigger = await openDropdown();
    fireEvent.click(screen.getByTestId("view-failing"));

    expect(failure).toHaveBeenCalledTimes(1);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.message).toBe("view persistence failed");
    expect(screen.queryByTestId("dropdown-content")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("throws a descriptive error when content is used without a dropdown root", () => {
    expect(() =>
      render(
        <DropdownMenuContent testID="orphan-content">
          <DropdownMenuItem>Orphan item</DropdownMenuItem>
        </DropdownMenuContent>,
      ),
    ).toThrow("MenuSurface must be used within a menu root");
  });
});
