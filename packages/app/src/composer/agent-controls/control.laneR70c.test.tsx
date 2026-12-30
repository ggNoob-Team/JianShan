/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentControlTrigger } from "./control";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => cleanup());

function TestIcon() {
  return null;
}

describe("agent control trigger interaction states", () => {
  it("shows the sheet label and selected value together", () => {
    const view = render(
      <AgentControlTrigger
        icon={TestIcon}
        surface="sheet"
        label="Model"
        value="GPT-5.4"
        onPress={vi.fn()}
        accessibilityLabel="Select model"
      />,
    );

    expect(view.getByRole("button", { name: "Select model" }).textContent).toContain("Model");
    expect(view.getByRole("button", { name: "Select model" }).textContent).toContain("GPT-5.4");
  });

  it("hides a toolbar value when the compact trigger is icon-only", () => {
    const view = render(
      <AgentControlTrigger
        icon={TestIcon}
        surface="toolbar"
        label="Mode"
        value="Build"
        showToolbarLabel={false}
        onPress={vi.fn()}
        accessibilityLabel="Select mode"
      />,
    );

    expect(view.getByRole("button", { name: "Select mode" }).textContent).toBe("");
  });

  it("does not invoke the selection handler while disabled", () => {
    const onPress = vi.fn();
    const view = render(
      <AgentControlTrigger
        icon={TestIcon}
        surface="toolbar"
        label="Mode"
        onPress={onPress}
        disabled
        accessibilityLabel="Select mode"
      />,
    );

    fireEvent.click(view.getByRole("button", { name: "Select mode" }));

    expect(onPress).not.toHaveBeenCalled();
  });
});
