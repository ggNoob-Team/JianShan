/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { RootErrorFallback } from "@/components/root-error-boundary";

const layoutState = vi.hoisted(() => ({ compact: false }));

vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => layoutState.compact,
}));

void testI18n;

beforeEach(() => {
  layoutState.compact = false;
  vi.stubGlobal("React", React);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("root error recovery", () => {
  it("keeps the failure details visible and reloads when the user chooses recovery", () => {
    const onReload = vi.fn();
    render(<RootErrorFallback error="Renderer failed: unable to connect" onReload={onReload} />);

    expect(screen.getByTestId("root-error-boundary")).not.toBeNull();
    expect(screen.getByTestId("root-error-boundary-details").textContent).toContain(
      "Renderer failed: unable to connect",
    );

    fireEvent.click(screen.getByTestId("root-error-boundary-reload"));

    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it("moves the reload action into the compact footer while retaining the message", () => {
    layoutState.compact = true;
    const onReload = vi.fn();
    render(<RootErrorFallback error="Session restore failed" onReload={onReload} />);

    expect(screen.getByTestId("root-error-boundary-details").textContent).toContain(
      "Session restore failed",
    );
    const reloadButtons = screen.getAllByTestId("root-error-boundary-reload");
    expect(reloadButtons).toHaveLength(1);
    fireEvent.click(reloadButtons[0]);
    expect(onReload).toHaveBeenCalledTimes(1);
  });
});
