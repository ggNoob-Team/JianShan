/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getMobileExternalProtocolRuntime,
  resetSharedMobileExternalProtocolRuntimeForTests,
} from "./internal/mobile-policy";
import { ExternalProtocolPromptSheet } from "./external-protocol-prompt-sheet";

interface MockTheme {
  colors: Record<string, string>;
  fontSize: Record<string, number>;
  spacing: Record<number, number>;
}

const storage = vi.hoisted(() => ({
  data: null as string | null,
  getItem: vi.fn(async () => storage.data),
  setItem: vi.fn(async (_key: string, value: string) => {
    storage.data = value;
  }),
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: storage.getItem,
    setItem: storage.setItem,
  },
  getItem: storage.getItem,
  setItem: storage.setItem,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => {
      const messages: Record<string, string> = {
        "externalProtocolPrompt.title": "Open external app",
        "externalProtocolPrompt.message": `Allow ${values?.protocol ?? "app"} to open this link?`,
        "externalProtocolPrompt.destinationLabel": "Destination",
        "externalProtocolPrompt.alwaysAllow": `Always allow ${values?.protocol ?? "app"}`,
        "externalProtocolPrompt.open": "Open",
        "common.actions.cancel": "Cancel",
      };
      return messages[key] ?? key;
    },
  }),
}));
vi.mock("react-native", () => ({
  Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <span data-testid={testID}>{children}</span>
  ),
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: (theme: MockTheme) => object) =>
      factory({
        colors: new Proxy({}, { get: () => "#000" }),
        fontSize: new Proxy({}, { get: () => 14 }),
        spacing: new Proxy({}, { get: () => 0 }),
      }),
  },
}));
vi.mock("@/constants/platform", () => ({ isNative: true }));
vi.mock("@/components/adaptive-modal-sheet", () => ({
  AdaptiveModalSheet: ({
    children,
    header,
    onClose,
    testID,
    visible,
  }: {
    children?: React.ReactNode;
    header?: { title: string };
    onClose: () => void;
    testID?: string;
    visible: boolean;
  }) =>
    visible ? (
      <section data-testid={testID} aria-label={header?.title}>
        <button type="button" data-testid="external-protocol-sheet-close" onClick={onClose}>
          Close
        </button>
        {children}
      </section>
    ) : null,
}));
vi.mock("@/components/settings", () => ({
  SettingsCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  SettingsRow: ({
    children,
    hint,
    label,
  }: {
    children?: React.ReactNode;
    hint?: React.ReactNode;
    label?: string;
  }) => (
    <div>
      <span>{label}</span>
      <span>{hint}</span>
      {children}
    </div>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    testID,
  }: {
    children?: React.ReactNode;
    onPress?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/switch", () => ({
  Switch: function MockSwitch({
    onValueChange,
    testID,
    value,
  }: {
    onValueChange: (value: boolean) => void;
    testID?: string;
    value: boolean;
  }) {
    const handleClick = React.useCallback(() => onValueChange(!value), [onValueChange, value]);
    return <button type="button" data-testid={testID} aria-checked={value} onClick={handleClick} />;
  },
}));

beforeEach(() => {
  storage.data = null;
  storage.getItem.mockClear();
  storage.setItem.mockClear();
  resetSharedMobileExternalProtocolRuntimeForTests();
});

afterEach(() => cleanup());

describe("ExternalProtocolPromptSheet upstream AO70 Wave247", () => {
  it("blocks unsafe schemes without prompting and allows a custom scheme once", async () => {
    const runtime = getMobileExternalProtocolRuntime();

    expect(await runtime.policy.authorize("intent://scan")).toBe(false);
    expect(runtime.prompts.getPending()).toBeNull();

    const authorization = runtime.policy.authorize("obsidian://open?vault=synthetic");
    await waitFor(() => expect(screen.queryByTestId("external-protocol-prompt")).toBeNull());
    render(<ExternalProtocolPromptSheet />);
    await waitFor(() => expect(screen.getByTestId("external-protocol-prompt")).not.toBeNull());
    expect(screen.getByTestId("external-protocol-prompt-url").textContent).toBe(
      "obsidian://open?vault=synthetic",
    );

    fireEvent.click(screen.getByTestId("external-protocol-prompt-open"));
    expect(await authorization).toBe(true);
    expect(await runtime.policy.listAllowedProtocols()).toEqual([]);
  });

  it("persists an always-allow confirmation and bypasses the next prompt", async () => {
    const runtime = getMobileExternalProtocolRuntime();
    render(<ExternalProtocolPromptSheet />);

    const first = runtime.policy.authorize("obsidian://open/first");
    await waitFor(() => expect(screen.getByTestId("external-protocol-prompt")).not.toBeNull());
    fireEvent.click(screen.getByTestId("external-protocol-prompt-always-allow"));
    expect(
      screen.getByTestId("external-protocol-prompt-always-allow").getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByTestId("external-protocol-prompt-open"));
    expect(await first).toBe(true);
    expect(await runtime.policy.listAllowedProtocols()).toEqual(["obsidian:"]);
    expect(storage.data).toContain("obsidian:");
    expect(await runtime.policy.authorize("obsidian://open/second")).toBe(true);
    expect(runtime.prompts.getPending()).toBeNull();
  });

  it("returns false when the user cancels the visible prompt without persisting permission", async () => {
    const runtime = getMobileExternalProtocolRuntime();
    render(<ExternalProtocolPromptSheet />);

    const authorization = runtime.policy.authorize("synthetic-cancel://open");
    await waitFor(() => expect(screen.getByTestId("external-protocol-prompt")).not.toBeNull());
    fireEvent.click(screen.getByTestId("external-protocol-prompt-cancel"));

    expect(await authorization).toBe(false);
    expect(await runtime.policy.listAllowedProtocols()).toEqual([]);
    expect(screen.queryByTestId("external-protocol-prompt")).toBeNull();
  });
});
