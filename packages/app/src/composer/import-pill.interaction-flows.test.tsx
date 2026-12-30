/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { ComposerImportPill } from "@/composer/draft/import-pill";

beforeEach(async () => {
  await testI18n.changeLanguage("en");
  vi.stubGlobal("React", React);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("composer import pill", () => {
  it("exposes the import action with its translated visible label", () => {
    const onPress = vi.fn();
    render(<ComposerImportPill onPress={onPress} />);

    const pill = screen.getByRole("button", { name: "Import session" });
    expect(pill).not.toBeNull();
    expect(screen.getByTestId("composer-import-agent-pill")).not.toBeNull();
    fireEvent.click(pill);

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("keeps the import action visible but inert while disabled", () => {
    const onPress = vi.fn();
    render(<ComposerImportPill onPress={onPress} disabled />);

    const pill = screen.getByRole("button", { name: "Import session" });
    expect(pill).not.toBeNull();
    fireEvent.click(pill);

    expect(onPress).not.toHaveBeenCalled();
  });
});
