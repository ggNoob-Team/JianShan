/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DisclosureRow } from "@/agent-stream/disclosure";
import type { StreamViewportHandle } from "@/agent-stream/strategy";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { createToolCallExpansion } from "@/tool-calls/expansion";
import { ToolCallExpansionContext } from "@/tool-calls/expansion-context";
import { useToolCallController, type ToolCallControllerInput } from "./tool-call-detail-controller";

const sheet = vi.hoisted(() => ({ openToolCall: vi.fn(), updateToolCall: vi.fn() }));
vi.mock("./tool-call-sheet", () => ({ useToolCallSheet: () => sheet }));

const detail = { type: "read", filePath: "a.txt" } as const;
const detailCursor = { epoch: "epoch", seq: 3 };
const resolved = {
  detail: { type: "read", filePath: "a.txt", content: "full text" },
  error: null,
} as const;

function Call(props: ToolCallControllerInput) {
  const { badgeProps, presentation } = useToolCallController(props);
  return (
    <button type="button" aria-expanded={badgeProps.isExpanded} onClick={badgeProps.onToggle}>
      {presentation.detail?.type === "read" ? presentation.detail.content : null}
    </button>
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function mountCall(compact: boolean) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const expansion = createToolCallExpansion();
  const holdRow = vi.fn<StreamViewportHandle["holdRow"]>((_id, apply) => apply());
  const viewport = { scrollToBottom: vi.fn(), prepareForViewportChange: vi.fn(), holdRow };
  const viewportRef = React.createRef<StreamViewportHandle>();
  viewportRef.current = viewport;
  const loadDetail = vi.fn(async () => resolved);
  function render(key: string) {
    act(() =>
      root.render(
        <CompactViewportContext.Provider value={compact}>
          <ToolCallExpansionContext.Provider value={expansion}>
            <DisclosureRow rowId="row" viewportRef={viewportRef}>
              <Call
                key={key}
                itemId="item"
                toolName="Read"
                status="completed"
                detailOmitted
                detail={detail}
                detailCallId="call"
                detailCursor={detailCursor}
                loadDetail={loadDetail}
              />
            </DisclosureRow>
          </ToolCallExpansionContext.Provider>
        </CompactViewportContext.Provider>,
      ),
    );
  }
  render("initial");
  return {
    button: () => container.querySelector("button")!,
    holdRow,
    loadDetail,
    render,
    unmount: () => act(() => root.unmount()),
  };
}

it("loads on disclosure, keeps the row held, and restores an open tool on remount", async () => {
  const call = mountCall(false);
  try {
    expect(call.loadDetail).not.toHaveBeenCalled();
    await act(async () => call.button().click());
    expect(call.holdRow).toHaveBeenCalledWith("row", expect.any(Function), "top");
    expect(call.loadDetail).toHaveBeenCalledWith({
      cursor: detailCursor,
      callId: "call",
      name: "Read",
    });
    expect(call.button().textContent).toBe("full text");
    act(() => call.button().click());
    act(() => call.button().click());
    expect(call.loadDetail).toHaveBeenCalledOnce();
    await act(async () => call.render("remounted"));
    expect(call.button().getAttribute("aria-expanded")).toBe("true");
    expect(call.button().textContent).toBe("full text");
  } finally {
    call.unmount();
  }
});

it("updates only the requested compact sheet, without expanding the inline row", async () => {
  const call = mountCall(true);
  try {
    await act(async () => call.button().click());
    expect(call.holdRow).not.toHaveBeenCalled();
    expect(sheet.openToolCall).toHaveBeenCalledWith(
      expect.objectContaining({ showLoadingSkeleton: true }),
    );
    expect(sheet.updateToolCall).toHaveBeenCalledWith(
      sheet.openToolCall.mock.calls[0][0].requestKey,
      expect.objectContaining({ detail: resolved.detail, showLoadingSkeleton: false }),
    );
    expect(call.button().getAttribute("aria-expanded")).toBe("false");
  } finally {
    call.unmount();
  }
});
