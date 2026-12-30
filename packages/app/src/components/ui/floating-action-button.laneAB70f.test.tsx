/** @vitest-environment jsdom */
import React, { forwardRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { LucideIcon, LucideProps } from "lucide-react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Dimensions: {
    get: () => ({ width: 1024, height: 768 }),
    addEventListener: () => ({ remove: () => undefined }),
  },
  Platform: {
    OS: "web",
    select: (values: Record<string, unknown>) => values.web ?? values.default,
  },
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: () => new Proxy({}, { get: () => ({}) }),
  },
}));

vi.mock("@/styles/theme", () => ({
  ICON_SIZE: { lg: 24 },
  SPACING: { 4: 16 },
  BORDER_WIDTH: { 1: 1 },
  ICON_STROKE_WIDTH: 2,
}));

interface PressHighlightProps {
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: { disabled?: boolean };
  children?: React.ReactNode;
  disabled?: boolean;
  onPress?: () => void;
  testID?: string;
}

vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: forwardRef<HTMLButtonElement, PressHighlightProps>(function PressHighlight(
    {
      accessibilityLabel,
      accessibilityRole,
      accessibilityState,
      children,
      disabled,
      onPress,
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
        onClick={onPress}
        role={accessibilityRole}
        type="button"
      >
        {children}
      </button>
    );
  }),
}));

import { FloatingActionButton } from "./floating-action-button";

const PlusIcon: LucideIcon = forwardRef<SVGSVGElement, LucideProps>(function PlusIcon(
  { size, color },
  _ref,
) {
  return <span data-testid="plus-icon" data-size={size} data-color={color} />;
});

afterEach(cleanup);

describe("FloatingActionButton", () => {
  it("publishes its accessible action and invokes it from a user press", () => {
    const onPress = vi.fn();
    render(
      <FloatingActionButton
        accessibilityLabel="Create workspace"
        icon={PlusIcon}
        label="Create"
        onPress={onPress}
        testID="create-fab"
      />,
    );

    const button = screen.getByRole("button", { name: "Create workspace" });
    expect(button.getAttribute("data-testid")).toBe("create-fab");
    expect(screen.getByText("Create")).not.toBeNull();
    expect(screen.getByTestId("plus-icon").getAttribute("data-size")).toBe("24");

    fireEvent.click(button);

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("keeps a disabled action inert and exposes the disabled state", () => {
    const onPress = vi.fn();
    const { rerender } = render(
      <FloatingActionButton
        accessibilityLabel="Create workspace"
        disabled
        icon={PlusIcon}
        onPress={onPress}
        testID="create-fab"
      />,
    );

    const disabledButton = screen.getByRole("button", { name: "Create workspace" });
    expect(disabledButton.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(disabledButton);
    expect(onPress).not.toHaveBeenCalled();

    rerender(
      <FloatingActionButton
        accessibilityLabel="Create workspace"
        icon={PlusIcon}
        onPress={onPress}
        testID="create-fab"
      />,
    );

    const enabledButton = screen.getByRole("button", { name: "Create workspace" });
    expect(enabledButton.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(enabledButton);
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
