/** @vitest-environment jsdom */

import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import type { PendingPermission } from "@/types/shared";

interface MockTheme {
  borderRadius: Record<string, number>;
  borderWidth: Record<number, number>;
  colors: Record<string, string>;
  fontSize: Record<string, number>;
  fontWeight: Record<string, string>;
  spacing: Record<number, number>;
}

interface PressableProps {
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: { checked?: boolean; disabled?: boolean };
  children?: React.ReactNode;
  disabled?: boolean;
  onPress?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  role?: string;
  testID?: string;
}

const QUESTION_INPUT = {
  questions: [
    {
      question: "Synthetic deployment target",
      header: "Target",
      options: [{ label: "Synthetic staging" }, { label: "Synthetic production" }],
      multiSelect: false,
      allowOther: false,
      allowEmpty: false,
    },
  ],
};

const PERMISSION: PendingPermission = {
  key: "synthetic-permission",
  agentId: "synthetic-agent",
  request: {
    id: "synthetic-question-request",
    provider: "synthetic-provider",
    name: "AskUserQuestion",
    kind: "question",
    input: QUESTION_INPUT,
  },
};

const mocks = vi.hoisted(() => ({
  t: (key: string) => {
    const translations: Record<string, string> = {
      "message.question.submit": "Submit",
      "message.question.next": "Next",
      "common.actions.dismiss": "Dismiss",
      "message.question.answerPlaceholder": "Type an answer",
      "message.question.otherPlaceholder": "Other",
    };
    return translations[key] ?? key;
  },
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("lucide-react-native/icons/check", () => ({ default: () => null }));
vi.mock("lucide-react-native/icons/x", () => ({ default: () => null }));
vi.mock("@/components/ui/alert", () => ({
  Alert: ({ description }: { description?: string }) => <div role="alert">{description}</div>,
}));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => <span>Loading</span> }));
vi.mock("@/components/ui/form-field", () => ({ FormTextInput: () => null }));
vi.mock("@/components/ui/control-geometry", () => ({ CONTROL_FOCUS_RING_EXTENT: 0 }));
vi.mock("@/components/ui/scrollable-code-surface", () => ({ ScrollableCodeSurface: () => null }));
vi.mock("@/assistant-image/acquisition-cache", () => ({
  createAssistantImageOccurrenceKey: ({ agentId, itemId }: { agentId: string; itemId: string }) =>
    `${agentId}:${itemId}`,
}));
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <span>{text}</span>,
}));
vi.mock("@/components/markdown/occurrence-context", () => {
  const context = React.createContext({
    occurrenceKey: null as string | null,
    itemTimestampMs: null,
  });
  return {
    MarkdownOccurrenceContext: context,
    useMarkdownOccurrenceContext: () => ({ occurrenceKey: null, itemTimestampMs: null }),
  };
});
vi.mock("react-native-unistyles", () => {
  const theme: MockTheme = {
    borderRadius: new Proxy({}, { get: () => 0 }),
    borderWidth: new Proxy({}, { get: () => 1 }),
    colors: new Proxy({}, { get: () => "#000" }),
    fontSize: new Proxy({}, { get: () => 14 }),
    fontWeight: new Proxy({}, { get: () => "400" }),
    spacing: new Proxy({}, { get: () => 0 }),
  };
  return {
    StyleSheet: {
      create: (factory: (value: MockTheme) => object) => factory(theme),
    },
    useUnistyles: () => ({ theme }),
  };
});
vi.mock("react-native", () => ({
  Pressable: function MockPressable({
    accessibilityLabel,
    accessibilityRole,
    accessibilityState,
    children,
    disabled,
    onPress,
    role,
    testID,
  }: PressableProps) {
    return (
      <button
        type="button"
        aria-checked={accessibilityState?.checked}
        aria-label={accessibilityLabel}
        data-testid={testID}
        disabled={disabled}
        role={accessibilityRole ?? role}
        onClick={onPress}
      >
        {children}
      </button>
    );
  },
  ScrollView: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  useWindowDimensions: () => ({ height: 800, width: 800 }),
}));

import { QuestionFormCard } from "./question-form-card";

beforeEach(() => undefined);
afterEach(() => cleanup());

function mountCard(input: {
  isResponding?: boolean;
  onRespond: (response: AgentPermissionResponse) => void;
  responseError?: string | null;
}) {
  return render(
    <QuestionFormCard
      permission={PERMISSION}
      onRespond={input.onRespond}
      isResponding={input.isResponding ?? false}
      responseError={input.responseError ?? null}
    />,
  );
}

describe("QuestionFormCard upstream AO70 Wave203", () => {
  it("requires a visible answer, then submits the selected answer through the real card", () => {
    const onRespond = vi.fn<(response: AgentPermissionResponse) => void>();
    mountCard({ onRespond });

    expect(screen.getByTestId("question-form-primary-action").hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Synthetic staging" }));
    expect(screen.getByTestId("question-form-primary-action").hasAttribute("disabled")).toBe(false);

    fireEvent.click(screen.getByTestId("question-form-primary-action"));

    expect(onRespond).toHaveBeenCalledTimes(1);
    expect(onRespond.mock.calls[0]?.[0]).toEqual({
      behavior: "allow",
      updatedInput: {
        ...QUESTION_INPUT,
        answers: {
          Target: "Synthetic staging",
          "Synthetic deployment target": "Synthetic staging",
        },
      },
    });
  });

  it("shows a rejected submission and permits recovery with a new answer", () => {
    const onRespond = vi.fn<(response: AgentPermissionResponse) => void>();
    const rendered = mountCard({ onRespond });

    fireEvent.click(screen.getByRole("radio", { name: "Synthetic staging" }));
    fireEvent.click(screen.getByTestId("question-form-primary-action"));
    expect(onRespond).toHaveBeenCalledTimes(1);

    rendered.rerender(
      <QuestionFormCard
        permission={PERMISSION}
        onRespond={onRespond}
        isResponding={false}
        responseError="Synthetic response rejected"
      />,
    );
    expect(screen.getByRole("alert").textContent).toBe("Synthetic response rejected");

    fireEvent.click(screen.getByRole("radio", { name: "Synthetic production" }));
    fireEvent.click(screen.getByTestId("question-form-primary-action"));

    expect(onRespond).toHaveBeenCalledTimes(2);
    expect(onRespond.mock.calls[1]?.[0]).toEqual({
      behavior: "allow",
      updatedInput: {
        ...QUESTION_INPUT,
        answers: {
          Target: "Synthetic production",
          "Synthetic deployment target": "Synthetic production",
        },
      },
    });
  });

  it("disables submit and dismiss while the parent is responding", () => {
    const onRespond = vi.fn<(response: AgentPermissionResponse) => void>();
    mountCard({ onRespond, isResponding: true });

    expect(screen.getByTestId("question-form-primary-action").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("question-form-dismiss").hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Synthetic staging" }));
    expect(onRespond).not.toHaveBeenCalled();
  });
});
