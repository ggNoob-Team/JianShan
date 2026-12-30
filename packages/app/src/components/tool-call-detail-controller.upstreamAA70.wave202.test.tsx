/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DisclosureRow } from "@/agent-stream/disclosure";
import type { StreamViewportHandle } from "@/agent-stream/strategy";
import type { ToolCallDetail } from "@getpaseo/protocol/agent-types";
import type {
  ToolCallDetailRequest,
  ToolCallDetailResolution,
} from "@/timeline/agent-timeline-item-detail";
import { createToolCallExpansion } from "@/tool-calls/expansion";
import { ToolCallExpansionContext } from "@/tool-calls/expansion-context";
import type { ToolCallSheetData } from "./tool-call-sheet";
import { useToolCallController, type ToolCallControllerInput } from "./tool-call-detail-controller";

const { sheet, layoutState, mockIcon } = vi.hoisted(() => ({
  sheet: {
    openToolCall: vi.fn<(data: ToolCallSheetData) => void>(),
    updateToolCall: vi.fn<(requestKey: string, update: Partial<ToolCallSheetData>) => void>(),
  },
  layoutState: { compact: false },
  mockIcon: () => null,
}));

vi.mock("./tool-call-sheet", () => ({ useToolCallSheet: () => sheet }));
vi.mock("./plan-card", () => ({
  PlanCard: ({ text, outcome }: { text: string; outcome?: string }) => (
    <div data-testid="plan-card">{`${text}:${outcome ?? ""}`}</div>
  ),
}));
vi.mock("./tool-call-details", () => ({
  ToolCallDetailsContent: ({
    detail,
    errorText,
    loadErrorText,
    showLoadingSkeleton,
  }: {
    detail?: ToolCallDetail;
    errorText?: string;
    loadErrorText?: string | null;
    showLoadingSkeleton?: boolean;
  }) => (
    <div data-testid="tool-call-details">
      <span data-testid="detail-type">{detail?.type ?? "none"}</span>
      <span data-testid="detail-content">
        {detail?.type === "read" ? (detail.content ?? "") : ""}
      </span>
      <span data-testid="detail-error">{errorText ?? ""}</span>
      <span data-testid="detail-load-error">{loadErrorText ?? ""}</span>
      <span data-testid="detail-loading">{showLoadingSkeleton ? "loading" : "ready"}</span>
    </div>
  ),
}));
vi.mock("@/constants/layout", () => ({
  useIsCompactFormFactor: () => layoutState.compact,
}));
vi.mock("@/tool-calls/use-target-agent-title", () => ({
  useTargetAgentTitle: () => undefined,
}));
vi.mock("@/utils/tool-call-icon", () => ({ resolveToolCallIcon: mockIcon }));

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolvePromise: ((value: T) => void) | undefined;
  let rejectPromise: ((error: Error) => void) | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    resolve(value: T) {
      if (!resolvePromise) throw new Error("deferred resolver is unavailable");
      resolvePromise(value);
    },
    reject(error: Error) {
      if (!rejectPromise) throw new Error("deferred rejecter is unavailable");
      rejectPromise(error);
    },
  };
}

type ControllerSurfaceProps = ToolCallControllerInput;

function ControllerSurface(input: ControllerSurfaceProps) {
  const { badgeProps, presentation, planCard } = useToolCallController(input);
  const details = badgeProps.renderDetails?.() ?? null;
  return (
    <div>
      <span data-testid="label">{badgeProps.label}</span>
      <span data-testid="loading">{badgeProps.isLoading ? "loading" : "ready"}</span>
      <span data-testid="error-state">{badgeProps.isError ? "error" : "ok"}</span>
      <span data-testid="summary">{badgeProps.secondaryLabel ?? ""}</span>
      <span data-testid="presentation-detail">
        {presentation.detail?.type === "read" ? (presentation.detail.content ?? "") : ""}
      </span>
      <button
        type="button"
        data-testid="toggle"
        aria-expanded={badgeProps.isExpanded}
        onClick={badgeProps.onToggle}
      >
        toggle
      </button>
      <button type="button" data-testid="open-file" onClick={badgeProps.onOpenFile}>
        open file
      </button>
      <div data-testid="details-slot">{details}</div>
      <div data-testid="plan-slot">{planCard}</div>
    </div>
  );
}

interface MountedController {
  container: HTMLDivElement;
  root: Root;
  holdRow: ReturnType<typeof vi.fn<StreamViewportHandle["holdRow"]>>;
  loadDetail: NonNullable<ToolCallControllerInput["loadDetail"]>;
  render(input: ControllerSurfaceProps): void;
  unmount(): void;
}

function mountController(input: ControllerSurfaceProps): MountedController {
  const container = document.createElement("div");
  const root = createRoot(container);
  const expansion = createToolCallExpansion();
  const holdRow = vi.fn<StreamViewportHandle["holdRow"]>((_rowId, apply) => {
    apply();
  });
  const viewport: StreamViewportHandle = {
    scrollToBottom: vi.fn(),
    prepareForViewportChange: vi.fn(),
    holdRow,
  };
  const viewportRef = React.createRef<StreamViewportHandle>();
  viewportRef.current = viewport;

  function render(nextInput: ControllerSurfaceProps): void {
    act(() => {
      root.render(
        <ToolCallExpansionContext.Provider value={expansion}>
          <DisclosureRow rowId="tool-row" viewportRef={viewportRef}>
            <ControllerSurface {...nextInput} />
          </DisclosureRow>
        </ToolCallExpansionContext.Provider>,
      );
    });
  }

  render(input);
  const loadDetail = input.loadDetail;
  if (!loadDetail) throw new Error("loadDetail is required for this mounted fixture");
  return {
    container,
    root,
    holdRow,
    loadDetail,
    render,
    unmount() {
      act(() => root.unmount());
    },
  };
}

function readDetail(content?: string): ToolCallDetail {
  return { type: "read", filePath: "src/app.ts", content };
}

function makeInput(
  loadDetail: (request: ToolCallDetailRequest) => Promise<ToolCallDetailResolution>,
  overrides: Partial<ToolCallControllerInput> = {},
): ControllerSurfaceProps {
  return {
    itemId: "call-1",
    toolName: "Read",
    status: "completed",
    detail: readDetail("summary text"),
    detailOmitted: true,
    detailCursor: { epoch: "epoch-1", seq: 4 },
    detailCallId: "detail-call-1",
    loadDetail,
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  layoutState.compact = false;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  layoutState.compact = false;
});

describe("mounted tool-call detail controller behavior", () => {
  it("holds the inline row, loads omitted detail, opens files, and cleans up expansion state", async () => {
    const deferred = createDeferred<ToolCallDetailResolution>();
    const loadDetail = vi.fn<(request: ToolCallDetailRequest) => Promise<ToolCallDetailResolution>>(
      () => deferred.promise,
    );
    const expandedStates: boolean[] = [];
    const openedFiles: string[] = [];
    const mounted = mountController(
      makeInput(loadDetail, {
        onInlineDetailsExpandedChange: (expanded) => expandedStates.push(expanded),
        onOpenFilePath: (filePath) => openedFiles.push(filePath),
      }),
    );

    try {
      expect(mounted.container.querySelector('[data-testid="loading"]')?.textContent).toBe("ready");
      expect(mounted.container.querySelector('[data-testid="detail-content"]')?.textContent).toBe(
        "summary text",
      );
      expect(
        mounted.container.querySelector('[data-testid="toggle"]')?.getAttribute("aria-expanded"),
      ).toBe("false");

      await act(async () => {
        mounted.container.querySelector<HTMLButtonElement>('[data-testid="toggle"]')?.click();
      });
      expect(mounted.holdRow).toHaveBeenCalledTimes(1);
      expect(mounted.holdRow.mock.calls[0]?.[0]).toBe("tool-row");
      expect(mounted.holdRow.mock.calls[0]?.[2]).toBe("top");
      expect(loadDetail).toHaveBeenCalledTimes(1);
      expect(loadDetail.mock.calls[0]?.[0]).toEqual({
        cursor: { epoch: "epoch-1", seq: 4 },
        callId: "detail-call-1",
        name: "Read",
      });
      expect(mounted.container.querySelector('[data-testid="loading"]')?.textContent).toBe(
        "loading",
      );
      expect(mounted.container.querySelector('[data-testid="detail-loading"]')?.textContent).toBe(
        "loading",
      );
      expect(expandedStates).toEqual([false, true]);

      await act(async () => {
        deferred.resolve({ detail: readDetail("full file contents"), error: null });
        await deferred.promise;
      });
      expect(mounted.container.querySelector('[data-testid="loading"]')?.textContent).toBe("ready");
      expect(mounted.container.querySelector('[data-testid="detail-content"]')?.textContent).toBe(
        "full file contents",
      );
      expect(mounted.container.querySelector('[data-testid="detail-loading"]')?.textContent).toBe(
        "ready",
      );

      mounted.container.querySelector<HTMLButtonElement>('[data-testid="open-file"]')?.click();
      expect(openedFiles).toEqual(["src/app.ts"]);

      mounted.unmount();
      expect(expandedStates).toEqual([false, true, false]);
    } finally {
      if (mounted.container.isConnected) mounted.unmount();
    }
  });

  it("coalesces compact sheet loading and updates the same request after resolution", async () => {
    layoutState.compact = true;
    const deferred = createDeferred<ToolCallDetailResolution>();
    const loadDetail = vi.fn<(request: ToolCallDetailRequest) => Promise<ToolCallDetailResolution>>(
      () => deferred.promise,
    );
    const mounted = mountController(makeInput(loadDetail));

    try {
      await act(async () => {
        mounted.container.querySelector<HTMLButtonElement>('[data-testid="toggle"]')?.click();
      });
      expect(mounted.holdRow).not.toHaveBeenCalled();
      expect(sheet.openToolCall).toHaveBeenCalledTimes(1);
      const opened = sheet.openToolCall.mock.calls[0]?.[0];
      expect(opened?.requestKey).toBe(JSON.stringify(["Read", "detail-call-1", "epoch-1", 4]));
      expect(opened?.toolName).toBe("Read");
      expect(opened?.showLoadingSkeleton).toBe(true);
      expect(opened?.detail).toBeUndefined();

      await act(async () => {
        deferred.resolve({ detail: readDetail("compact result"), error: null });
        await deferred.promise;
      });
      expect(sheet.updateToolCall).toHaveBeenCalledTimes(1);
      const update = sheet.updateToolCall.mock.calls[0];
      expect(update?.[0]).toBe(opened?.requestKey);
      expect(update?.[1]).toEqual(
        expect.objectContaining({
          detail: readDetail("compact result"),
          loadErrorText: null,
          showLoadingSkeleton: false,
        }),
      );
      expect(
        mounted.container.querySelector('[data-testid="toggle"]')?.getAttribute("aria-expanded"),
      ).toBe("false");

      await act(async () => {
        mounted.container.querySelector<HTMLButtonElement>('[data-testid="toggle"]')?.click();
      });
      expect(loadDetail).toHaveBeenCalledTimes(1);
      expect(sheet.openToolCall).toHaveBeenCalledTimes(2);
    } finally {
      mounted.unmount();
    }
  });

  it("keeps a detail-load failure visible and clears it when detail is no longer omitted", async () => {
    const loadDetail = vi.fn<(request: ToolCallDetailRequest) => Promise<ToolCallDetailResolution>>(
      () => Promise.reject(new Error("timeline detail unavailable")),
    );
    const mounted = mountController(makeInput(loadDetail, { status: "failed" }));

    try {
      await act(async () => {
        mounted.container.querySelector<HTMLButtonElement>('[data-testid="toggle"]')?.click();
      });
      expect(loadDetail).toHaveBeenCalledTimes(1);
      expect(mounted.container.querySelector('[data-testid="error-state"]')?.textContent).toBe(
        "error",
      );
      expect(
        mounted.container.querySelector('[data-testid="detail-load-error"]')?.textContent,
      ).toBe("timeline detail unavailable");
      expect(mounted.container.querySelector('[data-testid="detail-error"]')?.textContent).toBe("");

      mounted.render(makeInput(loadDetail, { detailOmitted: false, status: "completed" }));
      expect(
        mounted.container.querySelector('[data-testid="detail-load-error"]')?.textContent,
      ).toBe("");
      expect(mounted.container.querySelector('[data-testid="error-state"]')?.textContent).toBe(
        "ok",
      );
    } finally {
      mounted.unmount();
    }
  });

  it("uses fallback args and result for a completed non-omitted call", () => {
    const loadDetail =
      vi.fn<(request: ToolCallDetailRequest) => Promise<ToolCallDetailResolution>>();
    const mounted = mountController(
      makeInput(loadDetail, {
        detailOmitted: false,
        detail: undefined,
        args: { path: "src/app.ts" },
        result: { bytes: 42 },
        hideSummaryWhenCollapsed: true,
      }),
    );

    try {
      expect(mounted.container.querySelector('[data-testid="loading"]')?.textContent).toBe("ready");
      expect(mounted.container.querySelector('[data-testid="detail-type"]')?.textContent).toBe(
        "unknown",
      );
      expect(mounted.container.querySelector('[data-testid="detail-content"]')?.textContent).toBe(
        "",
      );
      expect(mounted.container.querySelector('[data-testid="summary"]')?.textContent).toBe("");
      expect(loadDetail).not.toHaveBeenCalled();
    } finally {
      mounted.unmount();
    }
  });
});
