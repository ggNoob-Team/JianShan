/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComposerTrackRow } from "@/composer/tracks";
import { MenuRoot } from "@/components/ui/menu";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("composer track row actions", () => {
  it("runs a selected row action and requests menu dismissal", () => {
    const action = vi.fn();
    const menuChanges = vi.fn();

    render(
      <MenuRoot defaultOpen onOpenChange={menuChanges}>
        <ComposerTrackRow onPress={action} testID="track-row">
          Open tasks
        </ComposerTrackRow>
      </MenuRoot>,
    );

    expect(screen.getByText("Open tasks")).not.toBeNull();
    fireEvent.click(screen.getByTestId("track-row"));

    expect(action).toHaveBeenCalledTimes(1);
    expect(menuChanges).toHaveBeenCalledWith(false);
  });

  it("keeps the panel open when a row opts into an in-panel action", () => {
    const action = vi.fn();
    const menuChanges = vi.fn();

    render(
      <MenuRoot defaultOpen onOpenChange={menuChanges}>
        <ComposerTrackRow onPress={action} closeOnSelect={false} testID="track-row">
          Select task
        </ComposerTrackRow>
      </MenuRoot>,
    );

    fireEvent.click(screen.getByTestId("track-row"));

    expect(action).toHaveBeenCalledTimes(1);
    expect(menuChanges).not.toHaveBeenCalled();
  });

  it("does not invoke a disabled row action", () => {
    const action = vi.fn();
    const menuChanges = vi.fn();

    render(
      <MenuRoot defaultOpen onOpenChange={menuChanges}>
        <ComposerTrackRow onPress={action} disabled testID="track-row">
          Unavailable task
        </ComposerTrackRow>
      </MenuRoot>,
    );

    const row = screen.getByTestId("track-row");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.getAttribute("data-menu-disabled")).toBe("true");
    fireEvent.click(row);

    expect(menuChanges).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
  });

  it("renders a read-only row without presenting it as an action", () => {
    render(
      <MenuRoot>
        <ComposerTrackRow accessibilityLabel="Task details">Read-only task</ComposerTrackRow>
      </MenuRoot>,
    );

    expect(screen.getByLabelText("Task details")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
