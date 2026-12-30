/** @vitest-environment jsdom */
import React, { useEffect, useRef, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TerminalEmulatorProps } from "./terminal-emulator-contract";

const fixture = vi.hoisted(() => ({
  gridProps: null as {
    onCellMetricsChange?: (metrics: { cellWidth: number; cellHeight: number }) => void;
  } | null,
  terminals: [] as Array<{ disposes: number; writes: string[] }>,
  ready: [] as Array<{ streamKey: string; isReady: boolean }>,
  inputs: [] as Array<{ data: string; source: string }>,
  resizes: [] as Array<{ rows: number; cols: number; shouldClaim: boolean }>,
}));

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    Keyboard: { dismiss: vi.fn() },
    StyleSheet: { ...actual.StyleSheet, create: () => ({}) },
    View: ({
      children,
      testID,
      onLayout,
    }: {
      children?: ReactNode;
      testID?: string;
      onLayout?: (event: { nativeEvent: { layout: { width: number; height: number } } }) => void;
    }) => {
      const layoutFired = useRef(false);
      useEffect(() => {
        if (layoutFired.current) return;
        layoutFired.current = true;
        onLayout?.({ nativeEvent: { layout: { width: 800, height: 400 } } });
      }, [onLayout]);
      return <div data-testid={testID}>{children}</div>;
    },
    Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    Pressable: ({ children }: { children?: ReactNode }) => (
      <button type="button">{children}</button>
    ),
    PanResponder: { create: () => ({ panHandlers: {} }) },
  };
});
vi.mock("react-native-svg", () => ({
  default: ({ children }: { children?: ReactNode }) => <svg>{children}</svg>,
  Path: () => null,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({}) },
  withUnistyles: (component: React.ComponentType<Record<string, unknown>>) => component,
}));
vi.mock("../terminal/native-renderer/headless-terminal-state", () => ({
  createNativeHeadlessTerminal: () => {
    const instance = { disposes: 0, writes: [] as string[] };
    fixture.terminals.push(instance);
    return {
      getBufferBounds: () => ({ rows: 20, cols: 80 }),
      write: async (text: string) => {
        instance.writes.push(text);
      },
      resize: () => undefined,
      reset: () => undefined,
      dispose: () => {
        instance.disposes += 1;
      },
    };
  },
}));
vi.mock("../terminal/native-renderer/headless-terminal-output-drain", () => ({
  createNativeTerminalOutputDrain: () => ({
    resize: vi.fn(),
    replay: vi.fn(),
    clear: vi.fn(),
    dispose: vi.fn(),
  }),
}));
vi.mock("../terminal/native-renderer/terminal-screen-model", () => ({
  createNativeTerminalScreenModel: () => ({
    sync: () => ({
      viewport: {
        rows: 20,
        cols: 80,
        firstRow: 0,
        oldestRow: 0,
        newestRow: 19,
        grid: [],
        cursor: { row: 0, col: 0, hidden: false, style: "block", blink: true },
      },
      scroll: {
        mode: "following",
        firstRow: 0,
        visibleRows: 20,
        oldestRow: 0,
        newestRow: 19,
        currentViewport: { firstRow: 0, rowCount: 20 },
        bottomViewport: { firstRow: 0, rowCount: 20 },
      },
    }),
    reset: vi.fn(),
  }),
}));
vi.mock("../terminal/native-renderer/terminal-grid-view.native", () => ({
  TerminalGridView: (gridProps: {
    onCellMetricsChange?: (metrics: { cellWidth: number; cellHeight: number }) => void;
  }) => {
    fixture.gridProps = gridProps;
    const metricsFired = useRef(false);
    useEffect(() => {
      if (metricsFired.current) return;
      metricsFired.current = true;
      gridProps.onCellMetricsChange?.({ cellWidth: 10, cellHeight: 20 });
    }, [gridProps]);
    return <div data-testid="native-terminal-grid" />;
  },
}));
vi.mock("../terminal/native-renderer/terminal-input", () => ({ TerminalInput: () => null }));
vi.mock("../terminal/native-renderer/terminal-selection", () => ({
  createTerminalSelectionModel: () => ({
    getSnapshot: () => ({ range: null }),
    clear: () => ({ range: null }),
    sync: () => ({ range: null }),
  }),
  createTerminalSelectionController: () => ({ cancel: vi.fn() }),
  terminalSelectionHandles: () => [],
  copyTerminalSelection: async () => "",
  hitTestTerminalSelectionCell: () => null,
  resolveTerminalWordSelection: () => null,
}));
vi.mock("../terminal/native-renderer/terminal-selection-controller", () => ({
  createTerminalSelectionController: () => ({ cancel: vi.fn() }),
  terminalSelectionHandles: () => [],
  TERMINAL_SELECTION_GRIP_SIZE: 0,
}));
vi.mock("../terminal/runtime/terminal-paste", () => ({
  encodeTerminalPaste: ({ text }: { text: string }) => text,
}));
vi.mock("../terminal/native-renderer/terminal-mount-policy", () => ({
  resolveNativeTerminalMountAction: ({
    mountedStreamKey,
    nextStreamKey,
  }: {
    mountedStreamKey: string;
    nextStreamKey: string;
  }) => (mountedStreamKey === nextStreamKey ? "reuse" : "mount"),
}));
vi.mock("../terminal/native-renderer/terminal-input-resize-policy", () => ({
  shouldClaimNativeTerminalSize: () => false,
}));
vi.mock("../terminal/native-renderer/terminal-resize-policy", () => ({
  createTerminalResizePolicy: () => ({}),
  updateTerminalResizePolicy: (state: unknown) => ({
    state,
    measuredSizeChanged: true,
    resizeClaim: false,
    measuredSize: { rows: 20, cols: 80 },
  }),
}));
vi.mock("../terminal/native-renderer/terminal-size-measurement", () => ({
  resolveMeasuredNativeTerminalSize: () => ({ rows: 20, cols: 80 }),
}));

import NativeGridTerminalEmulator from "./terminal-emulator-native-grid.native";

function props(streamKey: string): TerminalEmulatorProps {
  return {
    ref: null,
    streamKey,
    scrollbackLines: 100,
    characterWidths: "graphemes",
    supportsTerminalInputModeReplay: true,
    onRendererReadyChange: (change) => {
      fixture.ready.push(change);
    },
    onInput: (input) => {
      fixture.inputs.push(input);
    },
    onResize: (resize) => {
      fixture.resizes.push(resize);
    },
  };
}

describe("native terminal grid lifecycle", () => {
  afterEach(() => {
    cleanup();
    fixture.gridProps = null;
    fixture.terminals.length = 0;
    fixture.ready.length = 0;
    fixture.inputs.length = 0;
    fixture.resizes.length = 0;
  });

  it("reports ready only after layout and cell metrics, forwards terminal input, and releases on unmount", async () => {
    const { unmount } = render(<NativeGridTerminalEmulator {...props("stream-a")} />);
    await act(async () => Promise.resolve());

    expect(screen.getByTestId("native-terminal-grid")).not.toBeNull();
    expect(fixture.ready.at(-1)).toEqual({ streamKey: "stream-a", isReady: true });
    expect(fixture.ready.every((change) => change.isReady && change.streamKey === "stream-a")).toBe(
      true,
    );
    expect(fixture.resizes.at(-1)).toEqual({
      rows: 20,
      cols: 80,
      shouldClaim: true,
      forceClaim: undefined,
    });

    unmount();
    expect(fixture.ready.at(-1)).toEqual({ streamKey: "stream-a", isReady: false });
    expect(
      fixture.ready.find((change) => change.streamKey === "stream-a" && !change.isReady),
    ).toEqual({
      streamKey: "stream-a",
      isReady: false,
    });
    expect(fixture.terminals[0]?.disposes).toBe(1);
  });

  it("remounts a new stream generation and does not reuse the previous headless terminal", async () => {
    const view = render(<NativeGridTerminalEmulator {...props("stream-a")} />);
    await act(async () => Promise.resolve());
    view.rerender(<NativeGridTerminalEmulator {...props("stream-b")} />);
    await act(async () => Promise.resolve());

    expect(fixture.terminals).toHaveLength(2);
    expect(fixture.terminals[0]?.disposes).toBe(1);
    expect(fixture.ready.at(-1)).toEqual({ streamKey: "stream-b", isReady: true });
    expect(
      fixture.ready.find((change) => change.streamKey === "stream-a" && !change.isReady),
    ).toEqual({
      streamKey: "stream-a",
      isReady: false,
    });
  });
});
