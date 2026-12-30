/** @vitest-environment jsdom */
import React, { act, useLayoutEffect, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { usePanelStore } from "@/stores/panel-store";
import {
  MobilePanelsProvider,
  useBlockMobilePanelOpenGestures,
  useIsMobilePanelActive,
  useLeftPanelWidth,
  useMobilePanelGestureRefs,
  useMobilePanelsRuntime,
  useSettledMobilePanel,
} from "./provider";

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const runtimeMock = vi.hoisted(() => {
  interface Reaction {
    read: () => unknown;
    react: (next: unknown, previous: unknown) => void;
  }
  let reaction: Reaction | null = null;
  return {
    setReaction(next: Reaction) {
      reaction = next;
    },
    flushReaction() {
      if (!reaction) return;
      reaction.react(reaction.read(), undefined);
    },
    leading: { placement: "overlay" as const, width: 320 },
    effectiveOverlay: "none" as const,
    viewport: { width: 390, height: 844 },
  };
});

vi.mock("react-native", () => ({
  AppState: {
    addEventListener: () => ({ remove: () => undefined }),
  },
  Keyboard: { dismiss: vi.fn() },
  Platform: { OS: "web" },
}));
vi.mock("@/constants/platform", () => ({ isWeb: true, isNative: false }));
vi.mock("@/keyboard", () => ({ hasSoftwareKeyboard: false }));
vi.mock("@/shell-layout/provider", () => ({
  useEffectiveOverlay: () => runtimeMock.effectiveOverlay,
  useLeadingRegionLayout: () => runtimeMock.leading,
  shellOverlayToMobilePanelTarget: (overlay: "leading" | "trailing" | "none") => {
    if (overlay === "leading") return "agent-list";
    if (overlay === "trailing") return "file-explorer";
    return "agent";
  },
}));
vi.mock("@/shell-layout/viewport-context", () => ({
  useViewportSnapshot: () => runtimeMock.viewport,
}));
vi.mock("react-native-worklets", () => ({
  runOnUISync: (callback: (...args: never[]) => void, ...args: never[]) => callback(...args),
  scheduleOnRN: (callback: (...args: never[]) => void, ...args: never[]) => callback(...args),
  scheduleOnUI: (callback: (...args: never[]) => void, ...args: never[]) => {
    callback(...args);
    runtimeMock.flushReaction();
  },
}));
vi.mock("react-native-reanimated", () => ({
  cancelAnimation: () => undefined,
  Easing: { bezier: () => () => 0 },
  useAnimatedReaction: (read: () => unknown, react: (next: unknown, previous: unknown) => void) => {
    runtimeMock.setReaction({ read, react });
    react(read(), undefined);
  },
  useSharedValue: <T,>(value: T) => {
    const ref = React.useRef<{ value: T } | null>(null);
    if (!ref.current) ref.current = { value };
    return ref.current;
  },
  withTiming: <T,>(value: T) => value,
}));
vi.mock("./switch-cover", () => ({
  WorkspaceSwitchProvider: ({ children }: { children: ReactNode }) => children,
}));

interface HarnessProps {
  blocked: boolean;
  onRender?: () => void;
  tick: number;
}

function Probe({ blocked, onRender, tick }: HarnessProps) {
  useBlockMobilePanelOpenGestures(blocked);
  const [, rerenderAfterBlockEffect] = useState(0);
  useLayoutEffect(() => {
    rerenderAfterBlockEffect((value) => value + 1);
  }, [blocked]);
  onRender?.();
  const runtime = useMobilePanelsRuntime();
  const settled = useSettledMobilePanel();
  const width = useLeftPanelWidth();
  const refs = useMobilePanelGestureRefs();
  const agentActive = useIsMobilePanelActive("agent");
  const listActive = useIsMobilePanelActive("agent-list");
  const explorerActive = useIsMobilePanelActive("file-explorer");
  return (
    <output
      data-testid="probe"
      data-tick={tick}
      data-width={width}
      data-blocked={String(runtime.openGesturesBlocked.value)}
      data-ref-count={refs.length}
      data-target={settled.target}
      data-revision={settled.revision}
      data-agent-active={String(agentActive)}
      data-list-active={String(listActive)}
      data-explorer-active={String(explorerActive)}
    />
  );
}

function mountHarness(initialBlocked = false): {
  host: HTMLDivElement;
  root: Root;
  renderProbe: (props: HarnessProps) => Promise<void>;
  unmount: () => Promise<void>;
} {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  return {
    host,
    root,
    async renderProbe(props) {
      await act(async () => {
        root.render(
          <MobilePanelsProvider>
            <Probe
              blocked={props.blocked ?? initialBlocked}
              onRender={props.onRender}
              tick={props.tick}
            />
          </MobilePanelsProvider>,
        );
      });
    },
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

afterEach(() => {
  vi.clearAllMocks();
  runtimeMock.leading.width = 320;
  runtimeMock.effectiveOverlay = "none";
  runtimeMock.viewport = { width: 390, height: 844 };
  usePanelStore.setState({ mobilePanel: { target: "agent", revision: 0 } });
});

describe("MobilePanelsProvider upstream AD70 wave260", () => {
  it("mounts the real provider and publishes each settled panel switch to consumers", async () => {
    const initial = usePanelStore.getState();
    const fixture = mountHarness();
    try {
      await fixture.renderProbe({ blocked: false, tick: 1 });
      const probe = () => fixture.host.querySelector<HTMLOutputElement>("[data-testid=probe]");
      expect(probe()?.dataset.target).toBe("agent");
      expect(probe()?.dataset.revision).toBe("0");
      expect(probe()?.dataset.agentActive).toBe("true");
      expect(probe()?.dataset.listActive).toBe("false");
      expect(probe()?.dataset.refCount).toBe("3");

      await act(async () => usePanelStore.getState().showMobileAgentList());
      expect(probe()?.dataset.target).toBe("agent-list");
      expect(probe()?.dataset.revision).toBe("1");
      expect(probe()?.dataset.agentActive).toBe("false");
      expect(probe()?.dataset.listActive).toBe("true");

      await act(async () => usePanelStore.getState().showMobileFileExplorer());
      expect(probe()?.dataset.target).toBe("file-explorer");
      expect(probe()?.dataset.revision).toBe("2");
      expect(probe()?.dataset.explorerActive).toBe("true");

      await act(async () => usePanelStore.getState().showMobileAgent());
      expect(probe()?.dataset.target).toBe("agent");
      expect(probe()?.dataset.revision).toBe("3");
      expect(probe()?.dataset.agentActive).toBe("true");
    } finally {
      await fixture.unmount();
      usePanelStore.setState(initial, true);
    }
  });

  it("exposes the resolved width and keeps gesture blocking owned by mounted consumers", async () => {
    const initial = usePanelStore.getState();
    const fixture = mountHarness();
    try {
      await fixture.renderProbe({ blocked: true, tick: 1 });
      const probe = () => fixture.host.querySelector<HTMLOutputElement>("[data-testid=probe]");
      expect(probe()?.dataset.width).toBe("320");
      expect(probe()?.dataset.blocked).toBe("true");
      expect(probe()?.dataset.refCount).toBe("3");

      runtimeMock.leading.width = 468;
      await fixture.renderProbe({ blocked: true, tick: 2 });
      expect(probe()?.dataset.width).toBe("468");
      expect(probe()?.dataset.blocked).toBe("true");

      await fixture.renderProbe({ blocked: false, tick: 3 });
      expect(probe()?.dataset.blocked).toBe("false");
      expect(probe()?.dataset.width).toBe("468");
    } finally {
      await fixture.unmount();
      usePanelStore.setState(initial, true);
    }
  });

  it("removes store and blocker subscriptions when the provider unmounts", async () => {
    const initial = usePanelStore.getState();
    const fixture = mountHarness();
    const renderSpy = vi.fn();
    try {
      await fixture.renderProbe({ blocked: true, onRender: renderSpy, tick: 1 });
      await act(async () => usePanelStore.getState().showMobileAgentList());
      expect(fixture.host.querySelector("[data-target=agent-list]")).not.toBeNull();
      const rendersBeforeUnmount = renderSpy.mock.calls.length;
      expect(rendersBeforeUnmount).toBeGreaterThan(1);

      await fixture.unmount();
      await act(async () => usePanelStore.getState().showMobileAgent());
      expect(renderSpy).toHaveBeenCalledTimes(rendersBeforeUnmount);
      expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
    } finally {
      usePanelStore.setState(initial, true);
    }
  });
});
