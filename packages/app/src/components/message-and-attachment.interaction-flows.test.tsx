/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AttachmentFrame, AttachmentLabel, AttachmentPill } from "@/components/attachment-pill";
import { UserMessageBubble, UserMessageBubbleText } from "@/components/user-message-bubble";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("message and attachment interactions", () => {
  it("renders a terminal user message with its visible prompt prefix and text", () => {
    render(
      <UserMessageBubble bubbleStyle="terminal" testID="message-bubble">
        <UserMessageBubbleText bubbleStyle="terminal" message="npm test" />
      </UserMessageBubble>,
    );

    expect(screen.getByTestId("message-bubble")).not.toBeNull();
    expect(screen.getByText("›")).not.toBeNull();
    expect(screen.getByText("npm test")).not.toBeNull();
  });

  it("shows the tonal message overlays only for a tonal bubble", () => {
    render(
      <UserMessageBubble bubbleStyle="tonal" testID="tonal-bubble">
        <UserMessageBubbleText bubbleStyle="tonal" message="A visible request" />
      </UserMessageBubble>,
    );

    expect(screen.getByTestId("tonal-bubble")).not.toBeNull();
    expect(screen.getByTestId("user-message-bubble-tonal-fill")).not.toBeNull();
    expect(screen.getByTestId("user-message-bubble-tonal-border")).not.toBeNull();
    expect(screen.getByText("A visible request")).not.toBeNull();
  });

  it("shows the editorial rail and keeps compact message text visible", () => {
    render(
      <UserMessageBubble bubbleStyle="editorial" compact testID="editorial-bubble">
        <UserMessageBubbleText bubbleStyle="editorial" compact message="Compact note" />
      </UserMessageBubble>,
    );

    expect(screen.getByTestId("editorial-bubble")).not.toBeNull();
    expect(screen.getByTestId("user-message-bubble-rail")).not.toBeNull();
    expect(screen.getByText("Compact note")).not.toBeNull();
  });

  it("opens and removes an attachment through the two visible pill actions", () => {
    const onOpen = vi.fn();
    const onRemove = vi.fn();
    render(
      <AttachmentPill
        onOpen={onOpen}
        onRemove={onRemove}
        openAccessibilityLabel="Open screenshot"
        removeAccessibilityLabel="Remove screenshot"
        testID="attachment-pill"
      >
        <AttachmentLabel title="screenshot.png" subtitle="PNG image" />
      </AttachmentPill>,
    );

    expect(screen.getByTestId("attachment-pill")).not.toBeNull();
    expect(screen.getByText("screenshot.png")).not.toBeNull();
    expect(screen.getByText("PNG image")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open screenshot" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove screenshot" }));

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("does not invoke either attachment action while the pill is disabled", () => {
    const onOpen = vi.fn();
    const onRemove = vi.fn();
    render(
      <AttachmentPill
        onOpen={onOpen}
        onRemove={onRemove}
        openAccessibilityLabel="Open disabled file"
        removeAccessibilityLabel="Remove disabled file"
        disabled
      >
        <AttachmentLabel title="disabled.txt" subtitle="Text file" />
      </AttachmentPill>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open disabled file" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove disabled file" }));

    expect(onOpen).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("keeps a read-only attachment frame non-actionable and makes an interactive frame pressable", () => {
    const onPress = vi.fn();
    const { rerender } = render(
      <AttachmentFrame testID="read-only-attachment" accessibilityLabel="Read-only image">
        <AttachmentLabel title="read-only.png" subtitle="PNG image" />
      </AttachmentFrame>,
    );

    expect(screen.getByTestId("read-only-attachment")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Read-only image" })).toBeNull();

    rerender(
      <AttachmentFrame
        onPress={onPress}
        testID="interactive-attachment"
        accessibilityLabel="Open read-only image"
      >
        <AttachmentLabel title="read-only.png" subtitle="PNG image" />
      </AttachmentFrame>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Open read-only image" }));

    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
