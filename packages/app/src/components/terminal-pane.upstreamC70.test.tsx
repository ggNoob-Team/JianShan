/** @vitest-environment jsdom */
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type KeyboardEvent,
} from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient, FileUploadResult } from "@getpaseo/client/internal/daemon-client";
import type { TerminalReplayEvent } from "@getpaseo/client";
import type { GetDirectorySuggestions } from "@/assistant-file-links/resolver";
import { DEFAULT_TERMINAL_INPUT_MODE_STATE } from "@getpaseo/protocol/terminal-input-mode";
import type { TerminalCommandExecutor } from "@/terminal/agent-prompt/operator-loop";
import { useSessionStore } from "@/stores/session-store";
import { i18n } from "@/i18n/i18next";
import { RetainedPanel } from "./retained-panel";
import type { TerminalEmulatorProps, TerminalEmulatorHandle } from "./terminal-emulator-contract";
import { TerminalPane } from "./terminal-pane";

void i18n;
type Stream = ReturnType<DaemonClient["observeTerminal"]>;
type FrameSink = Parameters<DaemonClient["observeTerminal"]>[1];
type PaneProps = ComponentProps<typeof TerminalPane>;

// Delay both stream acknowledgement and the renderer's first grid measurement.
// Keep a captured callback to simulate a final frame queued before disposal.
function observation(id: string, receive: FrameSink, subscriptionId: string) {
  const start = Promise.withResolvers<Awaited<Stream["ready"]>>();
  const release = vi.fn(async () => undefined);
  let observer: Parameters<Stream["subscribe"]>[0] | null = null;
  const handle: Stream = {
    subscriptionId,
    ready: start.promise,
    release,
    subscribe(next) {
      observer = next;
      return () => {
        observer = null;
      };
    },
  };
  return {
    handle,
    release,
    acknowledge() {
      start.resolve({
        terminalId: id,
        subscriptionId,
        requestId: subscriptionId,
        slot: 1,
        error: null,
      });
    },
    reject(message: string) {
      start.reject(new Error(message));
    },
    output(text: string) {
      receive({
        type: "output",
        terminalId: id,
        subscriptionId,
        data: new TextEncoder().encode(text),
      });
    },
    replay(replay: TerminalReplayEvent) {
      receive({ type: "replay", terminalId: id, subscriptionId, replay });
    },
    exit(error?: string) {
      if (!observer) throw new Error("No terminal exit listener");
      observer.update({
        type: "terminal_stream_exit",
        payload: { terminalId: id, subscriptionId, error },
      });
    },
  };
}
function host() {
  const streams: ReturnType<typeof observation>[] = [];
  const observeTerminal = vi.fn<DaemonClient["observeTerminal"]>((id, receive) => {
    const stream = observation(id, receive, `stream-${streams.length + 1}`);
    streams.push(stream);
    return stream.handle;
  });
  return {
    streams,
    observeTerminal,
    sendTerminalInput: vi.fn<DaemonClient["sendTerminalInput"]>(),
    uploadFile: vi.fn<DaemonClient["uploadFile"]>(),
    getDirectorySuggestions: vi.fn<GetDirectorySuggestions>(),
  };
}
let desk: ReturnType<typeof host>;
let build: ReturnType<typeof host>;
const edge = vi.hoisted(() => ({
  connected: true,
  visible: true,
  compact: false,
  sidebarOpen: false,
  software: false,
  shift: 0,
  local: false,
  focusSurface: vi.fn(),
  showSidebar: vi.fn(),
  blockSwipe: vi.fn(),
  showKeyboard: vi.fn(),
  blur: vi.fn(),
  claim: vi.fn(),
  clear: vi.fn(),
  paste: vi.fn(),
  find: { search: vi.fn(), clear: vi.fn(), setWidgetSize: vi.fn() },
  clipboardText: vi.fn(async () => ""),
  hasText: vi.fn(async () => false),
  hasImage: vi.fn(async () => false),
  image: vi.fn<() => Promise<{ data: string } | null>>(),
  writeClipboard: vi.fn(async () => undefined),
  openExternal: vi.fn(async () => undefined),
  proxy: vi.fn<(input: { serverId: string; url: string }) => boolean>(),
  error: vi.fn(),
  dismiss: vi.fn(),
  show: vi.fn(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (id: string) => (id === "desk" ? desk : build),
  useHostRuntimeIsConnected: () => edge.connected,
}));
vi.mock("@/hooks/use-settings", () => ({
  useAppSettings: () => ({
    settings: { monoFontFamily: "  Test Mono  ", terminalScrollbackLines: 480, codeFontSize: 15 },
  }),
}));
vi.mock("@/hooks/use-is-local-daemon", () => ({ useIsLocalDaemon: () => edge.local }));
vi.mock("@/hooks/use-app-visible", () => ({ useAppActivelyVisible: () => edge.visible }));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ show: edge.show, error: edge.error }),
}));
vi.mock("@/desktop/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/desktop/host")>()),
  getDesktopHost: () => null,
}));
vi.mock("@/desktop/browser/proxy", () => ({ shouldRouteWorkspaceUrlToProxiedBrowser: edge.proxy }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: edge.openExternal }));
vi.mock("expo-clipboard", () => ({ hasImageAsync: edge.hasImage, getImageAsync: edge.image }));
vi.mock("@/utils/clipboard", () => ({
  clipboardHasText: edge.hasText,
  readClipboardText: edge.clipboardText,
  copyToClipboard: edge.writeClipboard,
}));
vi.mock("@/constants/layout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/constants/layout")>()),
  useIsCompactFormFactor: () => edge.compact,
  getIsElectronRuntimeMac: () => false,
}));
vi.mock("@/keyboard", () => ({
  get hasSoftwareKeyboard() {
    return edge.software;
  },
  hasActiveOverlay: () => false,
  useKeyboardFocusSurface: edge.focusSurface,
  useHardwareKeyboardPresent: () => false,
  hasFocusManagingOverlay: () => false,
  getFocusedEditor: () => null,
}));
vi.mock("@/lib/overlay-root", () => ({ getFocusedOverlaySurface: () => null }));
vi.mock("@/keyboard/shift", () => ({
  useKeyboardShiftStyle: () => ({ shift: { value: edge.shift } }),
}));
vi.mock("@/mobile-panels/provider", () => ({ useBlockMobilePanelOpenGestures: edge.blockSwipe }));
vi.mock("@/stores/panel-store", () => ({
  selectPresentedMobilePanel: () => (edge.sidebarOpen ? "agent-list" : "agent"),
  usePanelStore: (select: (state: { showMobileAgentList: () => void }) => unknown) =>
    select({ showMobileAgentList: edge.showSidebar }),
}));
vi.mock("react-native-reanimated", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native-reanimated")>()),
  runOnJS: <T,>(fn: T) => fn,
  useAnimatedReaction: (read: () => number, react: (next: number, previous: number) => void) => {
    const current = read();
    const previous = useRef(current);
    useEffect(() => {
      const last = previous.current;
      previous.current = current;
      if (current !== last) react(current, last);
    }, [current, react]);
  },
}));
vi.mock("./file-drop/file-drop-backdrop", () => ({ FileDropBackdrop: () => null }));
vi.mock("@/components/ui/tooltip", async () => {
  const { Pressable } = await import("react-native");
  return {
    Tooltip: ({ children }: { children: ReactNode }) => children,
    TooltipTrigger: Pressable,
    TooltipContent: () => null,
  };
});
vi.mock("@/components/ui/dropdown-menu", () => ({ DropdownMenuTrigger: () => null }));

// The grid is an I/O boundary; TerminalPane still owns the stream, find widget,
// focus, clipboard, paste queue and modifier/key encoding.
let grid: TerminalEmulatorProps | null = null;
function renderer() {
  if (!grid) throw new Error("Expected a mounted terminal renderer");
  return grid;
}
vi.mock("./terminal-emulator", () => ({
  default: function Grid(props: TerminalEmulatorProps) {
    const [buffer, setBuffer] = useState("");
    useLayoutEffect(() => {
      grid = props;
      return () => {
        grid = null;
      };
    }, [props]);
    useImperativeHandle(
      props.ref,
      (): TerminalEmulatorHandle => ({
        writeOutput(bytes) {
          setBuffer((old) => old + new TextDecoder().decode(bytes));
        },
        replay(frame) {
          if (frame.type === "begin") setBuffer("");
          else if (frame.type === "data") {
            const text = new TextDecoder().decode(frame.data);
            setBuffer((old) => old + text);
          }
        },
        find: edge.find,
        paste: edge.paste,
        clear() {
          edge.clear();
          setBuffer("");
        },
        async copySelection(clipboard) {
          await clipboard.writeText(buffer);
          return buffer;
        },
        claimSize: edge.claim,
        blur: edge.blur,
        showKeyboard: edge.showKeyboard,
      }),
      [buffer],
    );
    const { onTerminalKey } = props;
    const keyDown = useCallback(
      (event: KeyboardEvent<HTMLPreElement>) => {
        void onTerminalKey?.({
          key: event.key,
          ctrl: event.ctrlKey,
          shift: event.shiftKey,
          alt: event.altKey,
          meta: event.metaKey,
        });
      },
      [onTerminalKey],
    );
    return (
      <pre data-testid={props.testId} tabIndex={0} onKeyDown={keyDown} onFocus={props.onFocus}>
        {buffer}
      </pre>
    );
  },
}));
let execute: TerminalCommandExecutor | null = null;
vi.mock("@/terminal/agent-prompt/terminal-agent-prompt", () => ({
  TerminalAgentPrompt: ({
    runCommands,
  }: ComponentProps<
    typeof import("@/terminal/agent-prompt/terminal-agent-prompt").TerminalAgentPrompt
  >) => {
    useLayoutEffect(() => {
      execute = runCommands;
      return () => {
        execute = null;
      };
    }, [runCommands]);
    return null;
  },
}));
function operator() {
  if (!execute) throw new Error("Expected a terminal prompt");
  return execute;
}
const base: PaneProps = {
  serverId: "desk",
  workspaceId: "work-a",
  projectId: "project",
  cwd: "/repo",
  terminalId: "shell-a",
  isWorkspaceFocused: true,
  isPaneFocused: true,
  onOpenFileExplorer: vi.fn(),
  onOpenPath: vi.fn(),
  onOpenBrowserUrl: vi.fn(),
};
const switched: Partial<PaneProps> = {
  serverId: "build",
  workspaceId: "work-b",
  cwd: "/remote",
  terminalId: "shell-b",
};
function page(overrides: Partial<PaneProps> = {}, active = true) {
  return (
    <RetainedPanel active={active}>
      <TerminalPane {...base} {...overrides} />
    </RetainedPanel>
  );
}
function surface() {
  return screen.getByTestId("terminal-surface");
}
function click(id: string) {
  fireEvent.click(screen.getByTestId(id));
}
function readiness(isReady = true) {
  const props = renderer();
  act(() => props.onRendererReadyChange?.({ streamKey: props.streamKey, isReady }));
}
function resize(rows: number, cols: number, shouldClaim = false) {
  act(() => {
    void renderer().onResize?.({ rows, cols, shouldClaim });
  });
}
function data(text: string, source: "terminal" | "wheel" = "terminal") {
  act(() => {
    void renderer().onInput?.({ data: text, source });
  });
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function attach() {
  readiness();
  const connection = desk.streams[0];
  await act(async () => connection.acknowledge());
  return connection;
}
function configure(serverId: string, restore = true, palette = false) {
  useSessionStore.getState().updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: null,
    features: {
      "terminal-restore-modes": restore,
      "terminal-input-mode-replay": true,
      "terminal-size-ownership": true,
      "terminal-palette-ownership": palette,
      "terminal-grapheme-widths": true,
    },
  });
}
function upload(path: string): FileUploadResult {
  return {
    requestId: "upload",
    error: null,
    file: {
      id: "saved",
      type: "uploaded_file",
      fileName: "clip.png",
      path,
      mimeType: "image/png",
      size: 3,
    },
  };
}
const image = { fileName: "my clip.png", mimeType: "image/png", bytes: Uint8Array.of(1, 2, 3) };
async function pasteFile() {
  await act(async () => {
    renderer().onFilePaste?.(Promise.resolve(image));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  desk = host();
  build = host();
  edge.compact = false;
  edge.sidebarOpen = false;
  edge.software = false;
  edge.shift = 0;
  edge.local = false;
  edge.connected = true;
  edge.visible = true;
  edge.hasText.mockResolvedValue(false);
  edge.hasImage.mockResolvedValue(false);
  edge.image.mockResolvedValue(null);
  edge.clipboardText.mockResolvedValue("");
  edge.proxy.mockReturnValue(false);
  edge.show.mockReturnValue(edge.dismiss);
  for (const id of ["desk", "build"]) {
    useSessionStore.getState().initializeSession(id, null);
    configure(id);
  }
});
afterEach(() => {
  cleanup();
  for (const id of ["desk", "build"]) useSessionStore.getState().clearSession(id);
  vi.useRealTimers();
});

describe("TerminalPane with an offline renderer and transport", () => {
  it("attaches at the measured grid, applies replay before live output, and ignores the previous workspace after switching", async () => {
    const view = render(page());
    expect(
      within(screen.getByTestId("terminal-attach-loading"))
        .getByRole("progressbar")
        .getAttribute("aria-label"),
    ).toBe("Loading...");
    expect(desk.observeTerminal).not.toHaveBeenCalled();
    resize(31.9, 101.8, true);
    readiness();
    expect(desk.sendTerminalInput).toHaveBeenCalledExactlyOnceWith("shell-a", {
      type: "resize",
      rows: 31,
      cols: 101,
      intent: "claim",
    });
    expect(desk.sendTerminalInput).toHaveBeenCalledBefore(desk.observeTerminal);
    expect(desk.observeTerminal).toHaveBeenCalledExactlyOnceWith("shell-a", expect.any(Function), {
      restore: { mode: "visible-snapshot", scrollbackLines: 480, size: { rows: 31, cols: 101 } },
    });
    const first = desk.streams[0];
    await act(async () => first.acknowledge());
    expect(screen.queryByTestId("terminal-attach-loading")).toBeNull();
    act(() => {
      first.replay({ type: "begin", rows: 31, cols: 101 });
      first.replay({ type: "data", data: new TextEncoder().encode("snapshot") });
      first.replay({ type: "end" });
      first.output(" + live");
    });
    expect(surface().textContent).toBe("snapshot + live");
    const old = renderer();
    view.rerender(page(switched));
    expect(first.release).toHaveBeenCalledTimes(1);
    expect(build.observeTerminal).not.toHaveBeenCalled();
    readiness();
    expect(build.observeTerminal).toHaveBeenCalledExactlyOnceWith("shell-b", expect.any(Function), {
      restore: { mode: "visible-snapshot", scrollbackLines: 480 },
    });
    const second = build.streams[0];
    await act(async () => {
      second.acknowledge();
      second.replay({ type: "begin" });
      second.output("remote");
    });
    act(() => {
      first.output("stale");
      first.exit("old session failed");
      old.onRendererReadyChange?.({ streamKey: old.streamKey, isReady: false });
    });
    await advance(125);
    expect(build.sendTerminalInput).not.toHaveBeenCalled();
    expect(surface().textContent).toBe("remote");
    expect(screen.queryByText("old session failed")).toBeNull();
    data("hello");
    expect(build.sendTerminalInput).toHaveBeenCalledExactlyOnceWith("shell-b", {
      type: "input",
      data: "hello",
    });
    view.unmount();
    expect(second.release).toHaveBeenCalledTimes(1);
    expect(grid).toBeNull();
  });
  it("surfaces a refused attach, reattaches after focus returns and drops a delayed failure after disconnect", async () => {
    const view = render(page());
    readiness();
    const first = desk.streams[0];
    await act(async () => first.reject("Snapshot could not be loaded"));
    expect(screen.getByText("Snapshot could not be loaded").textContent).toBe(
      "Snapshot could not be loaded",
    );
    expect(screen.queryByTestId("terminal-attach-loading")).toBeNull();
    expect(first.release).toHaveBeenCalledTimes(1);
    view.rerender(page({ isWorkspaceFocused: false }));
    view.rerender(page());
    expect(desk.observeTerminal).toHaveBeenCalledTimes(2);
    const retry = desk.streams[1];
    edge.connected = false;
    view.rerender(page());
    expect(screen.getByText("Host is not connected").textContent).toBe("Host is not connected");
    expect(retry.release).toHaveBeenCalledTimes(1);
    edge.connected = true;
    view.rerender(page());
    const live = desk.streams[2];
    await act(async () => {
      live.acknowledge();
      retry.reject("stale disconnect");
      live.output("connected again");
    });
    expect(surface().textContent).toBe("connected again");
    expect(screen.queryByText("stale disconnect")).toBeNull();
    expect(screen.queryByText("Snapshot could not be loaded")).toBeNull();
    act(() => live.exit());
    expect(edge.clear).toHaveBeenCalledTimes(1);
    expect(surface().textContent).toBe("");
    expect(screen.getByText("Terminal exited").textContent).toBe("Terminal exited");
    expect(live.release).toHaveBeenCalledTimes(1);
  });
  it("requires restore support and opens with the new host's capabilities after switching", async () => {
    configure("desk", false);
    const view = render(page());
    readiness();
    expect(screen.getByText("Update the host to view terminals.").textContent).toBe(
      "Update the host to view terminals.",
    );
    expect(desk.observeTerminal).not.toHaveBeenCalled();
    view.rerender(page(switched));
    readiness();
    await act(async () => build.streams[0].acknowledge());
    expect(screen.queryByText("Update the host to view terminals.")).toBeNull();
    expect(renderer()).toMatchObject({
      streamKey: "build:/remote:shell-b",
      characterWidths: "graphemes",
      supportsTerminalInputModeReplay: true,
      fontFamily: "Test Mono",
      fontSize: 15,
    });
    expect(build.observeTerminal).toHaveBeenCalledTimes(1);
  });
  it("coalesces resize bursts, deduplicates owner updates, ignores background measurements and cancels pending work", async () => {
    const view = render(page());
    await attach();
    expect(edge.claim).toHaveBeenCalledTimes(1);
    resize(0, 80);
    resize(20.9, 80, true);
    await advance(50);
    resize(30.5, 111.8);
    await advance(99);
    expect(desk.sendTerminalInput).not.toHaveBeenCalled();
    await advance(1);
    expect(desk.sendTerminalInput).toHaveBeenCalledExactlyOnceWith("shell-a", {
      type: "resize",
      rows: 30,
      cols: 111,
      intent: "claim",
    });
    resize(30, 111);
    await advance(100);
    expect(desk.sendTerminalInput).toHaveBeenCalledTimes(1);
    resize(31, 110);
    await advance(100);
    expect(desk.sendTerminalInput).toHaveBeenLastCalledWith("shell-a", {
      type: "resize",
      rows: 31,
      cols: 110,
      intent: "update",
    });
    view.rerender(page({}, false));
    resize(33, 100, true);
    await advance(100);
    expect(desk.sendTerminalInput).toHaveBeenCalledTimes(2);
    view.rerender(page());
    resize(34, 101, true);
    view.unmount();
    await advance(500);
    expect(desk.sendTerminalInput).toHaveBeenCalledTimes(2);
  });
  it("claims the palette and session focus only for the selected pane and refits after the keyboard settles", async () => {
    configure("desk", true, true);
    edge.compact = true;
    const view = render(page({ isPaneFocused: false }));
    await attach();
    fireEvent.focus(surface());
    expect(useSessionStore.getState().sessions.desk.focusedTerminalId).toBeNull();
    expect(desk.sendTerminalInput).not.toHaveBeenCalled();
    view.rerender(page());
    fireEvent.focus(surface());
    expect(useSessionStore.getState().sessions.desk.focusedTerminalId).toBe("shell-a");
    expect(desk.sendTerminalInput).toHaveBeenCalledTimes(2);
    expect(desk.sendTerminalInput).toHaveBeenLastCalledWith("shell-a", {
      type: "palette",
      intent: "claim",
      defaultColors: {
        foreground: expect.stringMatching(/^#/),
        background: expect.stringMatching(/^#/),
        cursor: expect.stringMatching(/^#/),
      },
    });
    const before = edge.claim.mock.calls.length;
    edge.shift = 260;
    view.rerender(page());
    expect(renderer().keyboardInset).toBe(260);
    expect(renderer().isKeyboardVisible).toBe(true);
    await advance(319);
    expect(edge.claim).toHaveBeenCalledTimes(before);
    await advance(1);
    expect(edge.claim).toHaveBeenCalledTimes(before + 1);
    edge.shift = 0;
    view.rerender(page());
    view.unmount();
    await advance(500);
    expect(edge.claim).toHaveBeenCalledTimes(before + 1);
  });
  it("encodes one-shot modifiers, cursor mode and raw input and resets them for a different terminal", async () => {
    edge.compact = true;
    const view = render(page());
    await attach();
    click("terminal-key-ctrl");
    data("wheel", "wheel");
    data("c");
    data("c");
    click("terminal-key-alt");
    data("multi");
    data("x");
    act(() => {
      void renderer().onInputModeChange?.({
        ...DEFAULT_TERMINAL_INPUT_MODE_STATE,
        applicationCursorKeys: true,
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "↑" }));
    expect(desk.sendTerminalInput.mock.calls).toEqual(
      ["wheel", "\x03", "c", "multi", "x", "\x1bOA"].map((value) => [
        "shell-a",
        { type: "input", data: value },
      ]),
    );
    fireEvent.keyDown(surface(), { key: "d", ctrlKey: true });
    expect(desk.sendTerminalInput).toHaveBeenLastCalledWith("shell-a", {
      type: "input",
      data: "\x04",
    });
    view.rerender(page({ terminalId: "next" }));
    readiness();
    await act(async () => desk.streams[1].acknowledge());
    click("terminal-key-up");
    expect(desk.sendTerminalInput).toHaveBeenLastCalledWith("next", {
      type: "input",
      data: "\x1b[A",
    });
    fireEvent.click(screen.getByRole("button", { name: "Show keyboard" }));
    expect(edge.showKeyboard).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Hide keyboard" }));
    expect(edge.blur).toHaveBeenCalledTimes(1);
    act(() => {
      renderer().onSwipeLeft?.();
      renderer().onSwipeRight?.();
    });
    expect(base.onOpenFileExplorer).toHaveBeenCalledTimes(1);
    expect(edge.showSidebar).toHaveBeenCalledTimes(1);
    expect(edge.blur).toHaveBeenCalledTimes(3);
    edge.sidebarOpen = true;
    view.rerender(page({ terminalId: "next" }));
    expect(edge.blur).toHaveBeenCalledTimes(4);
    expect(desk.observeTerminal).toHaveBeenCalledTimes(2);
  });
  it("opens Find on the active stream, navigates actual results, resets on renderer loss and unregisters the shortcut", async () => {
    const view = render(page());
    await attach();
    const find = () => fireEvent.keyDown(document, { key: "f", ctrlKey: true });
    expect(find()).toBe(false);
    const field = screen.getByRole("textbox", { name: "Find in pane" });
    fireEvent.change(field, { target: { value: "build" } });
    expect(edge.find.search).toHaveBeenCalledExactlyOnceWith("build");
    expect(screen.getByRole("status").textContent).toBe("No matches");
    act(() =>
      renderer().onFindResult?.({
        resultCount: 7,
        resultIndex: 2,
        limited: true,
        placement: "bottom",
      }),
    );
    expect(screen.getByRole("status").textContent).toBe("3 of 7+");
    fireEvent.click(screen.getByRole("button", { name: "Next match" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous match" }));
    expect(edge.find.search.mock.calls).toEqual([
      ["build"],
      ["build", "next"],
      ["build", "previous"],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Close Find" }));
    expect(edge.find.clear).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox")).toBeNull();
    act(() => renderer().onFindRequest?.());
    expect(screen.getByRole("textbox")).toHaveProperty("value", "build");
    readiness(false);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(find()).toBe(true);
    readiness();
    act(() => renderer().onFindRequest?.());
    expect(screen.getByRole("textbox")).toHaveProperty("value", "");
    view.unmount();
    expect(find()).toBe(true);
  });
  it("copies selected text, prefers a text paste and uploads clipboard images as bracketed host paths", async () => {
    edge.software = true;
    edge.compact = true;
    edge.hasText.mockResolvedValue(true);
    edge.hasImage.mockResolvedValue(true);
    edge.clipboardText.mockResolvedValueOnce("two lines\nnext");
    edge.image.mockResolvedValueOnce({ data: "data:image/png;base64,AQID" });
    desk.uploadFile.mockResolvedValueOnce(upload("/files/a b.png"));
    render(page());
    const stream = await attach();
    act(() => {
      stream.output("selected output");
      renderer().onSelectionChange?.(true);
    });
    expect(edge.blockSwipe).toHaveBeenLastCalledWith(true);
    await act(async () => click("terminal-copy"));
    expect(edge.writeClipboard).toHaveBeenCalledExactlyOnceWith("selected output");
    act(() => renderer().onSelectionChange?.(false));
    expect(screen.queryByTestId("terminal-copy")).toBeNull();
    expect(edge.blockSwipe).toHaveBeenLastCalledWith(false);
    await act(async () => click("terminal-paste"));
    expect(edge.paste).toHaveBeenCalledExactlyOnceWith("two lines\nnext");
    expect(edge.image).not.toHaveBeenCalled();
    act(() => {
      void renderer().onInputModeChange?.({
        ...DEFAULT_TERMINAL_INPUT_MODE_STATE,
        bracketedPaste: true,
      });
    });
    await act(async () => click("terminal-paste"));
    expect(desk.uploadFile).toHaveBeenCalledExactlyOnceWith({
      fileName: "clipboard.png",
      mimeType: "image/png",
      bytes: Uint8Array.of(1, 2, 3),
    });
    expect(desk.sendTerminalInput).toHaveBeenCalledExactlyOnceWith("shell-a", {
      type: "input",
      data: "\x1b[200~'/files/a b.png' \x1b[201~",
    });
    expect(edge.show.mock.calls).toEqual([
      ["Uploading file…", { durationMs: null, testID: "terminal-file-uploading" }],
      ["File uploaded", { variant: "success" }],
    ]);
    expect(edge.dismiss).toHaveBeenCalledTimes(1);
  });
  it("cancels queued paste work on interrupt and disconnect, and never inserts a late path into a replacement shell", async () => {
    const first = Promise.withResolvers<FileUploadResult>(),
      second = Promise.withResolvers<FileUploadResult>();
    desk.uploadFile.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const view = render(page());
    await attach();
    await pasteFile();
    await pasteFile();
    expect(desk.uploadFile).toHaveBeenCalledExactlyOnceWith({ ...image, fileName: "my_clip.png" });
    fireEvent.keyDown(surface(), { key: "c", ctrlKey: true });
    expect(edge.dismiss).toHaveBeenCalledTimes(1);
    await pasteFile();
    expect(desk.uploadFile).toHaveBeenCalledTimes(2);
    edge.connected = false;
    view.rerender(page());
    expect(edge.error).toHaveBeenCalledExactlyOnceWith(
      "Failed to paste file: Host is not connected",
    );
    expect(edge.dismiss).toHaveBeenCalledTimes(2);
    edge.connected = true;
    view.rerender(page(switched));
    readiness();
    await act(async () => {
      build.streams[0].acknowledge();
      first.resolve(upload("/old/a"));
      second.resolve(upload("/old/b"));
    });
    expect(desk.sendTerminalInput).toHaveBeenCalledExactlyOnceWith("shell-a", {
      type: "input",
      data: "\x03",
    });
    expect(build.sendTerminalInput).not.toHaveBeenCalled();
    build.uploadFile
      .mockResolvedValueOnce({ requestId: "failed", file: null, error: "Quota reached" })
      .mockResolvedValueOnce(upload("/new/b.png"));
    await pasteFile();
    expect(edge.error).toHaveBeenLastCalledWith("Failed to paste file: Quota reached");
    await pasteFile();
    expect(build.sendTerminalInput).toHaveBeenCalledExactlyOnceWith("shell-b", {
      type: "input",
      data: "'/new/b.png' ",
    });
  });
  it("drops local paths without uploading, resolves a file link after a failed lookup, and respects proxy routing", async () => {
    edge.local = true;
    const view = render(page());
    await attach();
    const file = new File(["demo"], "log notes.txt", { type: "text/plain" });
    Object.defineProperty(file, "path", { value: "/tmp/log notes.txt" });
    fireEvent.drop(surface(), {
      dataTransfer: { files: [file], getData: () => "", types: ["Files"] },
    });
    expect(desk.sendTerminalInput).toHaveBeenCalledExactlyOnceWith("shell-a", {
      type: "input",
      data: "'/tmp/log notes.txt'",
    });
    expect(desk.uploadFile).not.toHaveBeenCalled();
    const link = { text: "file.ts:12", path: "file.ts", lineStart: 12 };
    desk.getDirectorySuggestions
      .mockRejectedValueOnce(new Error("Host busy"))
      .mockResolvedValueOnce({ entries: [{ kind: "file", path: "app/file.ts" }], error: null });
    const resolve = renderer().onResolveLocalFileLink;
    if (!resolve) throw new Error("Renderer has no path resolver");
    await expect(
      resolve({ text: "/repo/app/file.ts:8", path: "/repo/app/file.ts" }),
    ).resolves.toMatchObject({ path: "/repo/app/file.ts", lineStart: 8 });
    expect(desk.getDirectorySuggestions).not.toHaveBeenCalled();
    await expect(resolve(link)).resolves.toBeNull();
    const result = await resolve(link);
    expect(result).toEqual({
      raw: "file.ts:12",
      path: "/repo/app/file.ts",
      lineStart: 12,
      lineEnd: undefined,
    });
    expect(desk.getDirectorySuggestions).toHaveBeenLastCalledWith({
      cwd: "/repo",
      query: "file.ts",
      matchMode: "suffix",
      includeFiles: true,
      includeDirectories: false,
      limit: 1,
    });
    if (!result) throw new Error("Expected a resolved source location");
    await renderer().onOpenLocalFileLink?.(result, "side");
    expect(base.onOpenPath).toHaveBeenCalledExactlyOnceWith(result, "side");
    edge.proxy.mockReturnValueOnce(true);
    await renderer().onOpenExternalUrl?.("http://localhost:4321");
    expect(base.onOpenBrowserUrl).toHaveBeenCalledExactlyOnceWith("http://localhost:4321");
    expect(edge.openExternal).not.toHaveBeenCalled();
    view.rerender(page({ onOpenBrowserUrl: undefined }));
    await renderer().onOpenExternalUrl?.("https://docs.invalid");
    expect(edge.openExternal).toHaveBeenCalledExactlyOnceWith("https://docs.invalid");
  });
  it("hands confirmation back to the user, waits for idle output and interrupts only an already-sent request", async () => {
    render(page());
    const stream = await attach();
    const onAwaitingInput = vi.fn();
    const pending = new AbortController();
    const result = operator()(["fixture-one", "fixture-two"], {
      signal: pending.signal,
      onAwaitingInput,
    });
    expect(desk.sendTerminalInput).toHaveBeenCalledExactlyOnceWith("shell-a", {
      type: "input",
      data: "fixture-one\rfixture-two\r",
    });
    act(() => stream.output("Continue? [y/N]"));
    await advance(120);
    expect(onAwaitingInput).toHaveBeenCalledExactlyOnceWith(
      "The command needs confirmation. Answer it directly in the terminal; the agent resumes afterwards.",
    );
    await advance(360);
    data("y");
    act(() => stream.output("\r\n\x1b[32mready\x1b[0m\r\n/repo $"));
    const completed = vi.fn();
    void result.then(completed);
    await advance(1080);
    expect(completed).not.toHaveBeenCalled();
    await advance(120);
    await expect(result).resolves.toEqual({
      output: "Continue? [y/N]\nready\n/repo $",
      canceled: false,
    });
    const cancel = new AbortController();
    const canceled = operator()(["fixture-three"], { signal: cancel.signal, onAwaitingInput });
    cancel.abort();
    await advance(120);
    await expect(canceled).resolves.toEqual({ output: "", canceled: true });
    expect(desk.sendTerminalInput).toHaveBeenLastCalledWith("shell-a", {
      type: "input",
      data: "\x03",
    });
    await expect(
      operator()(["not-sent"], { signal: cancel.signal, onAwaitingInput }),
    ).resolves.toEqual({ output: "", canceled: true });
    expect(desk.sendTerminalInput).toHaveBeenCalledTimes(4);
  });
  it("finishes an unattended capture only after idle and keeps later output out of its result", async () => {
    render(page());
    const stream = await attach();
    const onAwaitingInput = vi.fn();
    const result = operator()(["fixture-status"], {
      signal: new AbortController().signal,
      onAwaitingInput,
    });
    const completed = vi.fn();
    void result.then(completed);
    act(() => stream.output("progress 10%"));
    await advance(1320);
    expect(completed).not.toHaveBeenCalled();
    act(() => stream.output("\rprogress 100%\r\n\x1b]633;D;0\x07"));
    await advance(1080);
    expect(completed).not.toHaveBeenCalled();
    await advance(120);
    act(() => stream.output("later frame"));
    expect(surface().textContent).toContain("later frame");
    expect(completed).toHaveBeenCalledExactlyOnceWith({ output: "progress 100%", canceled: false });
    expect(onAwaitingInput).not.toHaveBeenCalled();
  });
});
