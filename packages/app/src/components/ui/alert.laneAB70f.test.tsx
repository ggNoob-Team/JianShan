/** @vitest-environment jsdom */
import React, { useCallback, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const theme = vi.hoisted(() => ({
  colors: {
    border: "#444",
    foreground: "#fff",
    foregroundMuted: "#aaa",
    statusSuccess: "#22c55e",
    destructive: "#ef4444",
    palette: {
      blue: { 300: "#93c5fd" },
      amber: { 500: "#f59e0b" },
    },
  },
}));

vi.mock("react-native", () => ({
  Platform: {
    select: (values: Record<string, unknown>) => values.web ?? values.default,
  },
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  View: ({
    accessibilityRole,
    children,
    testID,
  }: {
    accessibilityRole?: string;
    children?: React.ReactNode;
    testID?: string;
  }) => (
    <div data-testid={testID} role={accessibilityRole}>
      {children}
    </div>
  ),
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: () => new Proxy({}, { get: () => ({}) }),
  },
  useUnistyles: () => ({ theme }),
}));

vi.mock("lucide-react-native", () => ({
  AlertTriangle: () => <span data-testid="alert-icon-warning" />,
  CheckCircle2: () => <span data-testid="alert-icon-success" />,
  Info: () => <span data-testid="alert-icon-info" />,
  XCircle: () => <span data-testid="alert-icon-error" />,
}));

import { Alert } from "./alert";

const SYNC_DETAILS = <span data-testid="sync-details">Three files uploaded</span>;

function ConfirmationAlert(): React.ReactElement {
  const [state, setState] = useState<"ready" | "failed" | "success">("ready");
  const handleConfirm = useCallback(() => {
    setState((current) => (current === "ready" ? "failed" : "success"));
  }, []);
  let description = "Workspace deleted.";
  if (state === "ready") {
    description = "This action cannot be undone.";
  } else if (state === "failed") {
    description = "Could not delete the workspace. Try again.";
  }

  return (
    <Alert
      title="Delete workspace"
      description={description}
      variant="warning"
      testID="delete-alert"
    >
      {state === "success" ? (
        <span data-testid="delete-confirmed">Done</span>
      ) : (
        <button type="button" onClick={handleConfirm}>
          {state === "failed" ? "Retry delete" : "Confirm delete"}
        </button>
      )}
    </Alert>
  );
}

afterEach(cleanup);

describe("Alert", () => {
  it("renders the accessible warning content and its confirmation action", () => {
    render(<ConfirmationAlert />);

    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("data-testid")).toBe("delete-alert");
    expect(alert.textContent).toContain("Delete workspace");
    expect(alert.textContent).toContain("This action cannot be undone.");
    expect(screen.getByRole("button", { name: "Confirm delete" })).not.toBeNull();
    expect(
      screen.getByTestId("delete-alert").querySelector('[data-icon="TriangleAlert"]'),
    ).not.toBeNull();
  });

  it("keeps a failed operation actionable and recovers after retry", () => {
    render(<ConfirmationAlert />);

    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

    expect(screen.getByRole("alert").textContent).toContain(
      "Could not delete the workspace. Try again.",
    );
    expect(screen.getByRole("button", { name: "Retry delete" })).not.toBeNull();
    expect(screen.queryByTestId("delete-confirmed")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry delete" }));

    expect(screen.getByRole("alert").textContent).toContain("Workspace deleted.");
    expect(screen.getByTestId("delete-confirmed").textContent).toBe("Done");
    expect(screen.queryByRole("button", { name: "Retry delete" })).toBeNull();
  });

  it("renders a custom description node without duplicating the title", () => {
    render(<Alert title="Sync complete" description={SYNC_DETAILS} variant="success" />);

    expect(screen.getByRole("alert").textContent).toBe("Sync completeThree files uploaded");
    expect(screen.getByTestId("sync-details").textContent).toBe("Three files uploaded");
    expect(screen.getByTestId("sync-details")).not.toBeNull();
  });
});
