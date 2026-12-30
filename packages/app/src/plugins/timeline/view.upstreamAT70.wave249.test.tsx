/** @vitest-environment jsdom */

import React, { act, type ComponentType } from "react";
import { Text } from "react-native";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import type { PluginTimelineStreamItem } from "@/types/stream";

const installed = vi.hoisted(() => ({
  plugin: undefined as
    | {
        timelineRenderers: Array<{
          kind: string;
          version: number;
          schema: RendererSchema;
          Component: ComponentType<PluginTimelineItemProps>;
        }>;
      }
    | undefined,
}));

interface RendererSchema {
  safeParse(value: unknown): { success: true; data: unknown } | { success: false };
}

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "host-1", label: "Synthetic host" }],
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));
vi.mock("@/constants/platform", () => ({ isWeb: false }));
vi.mock("../registry", () => ({ useInstalledPlugin: () => installed.plugin }));
vi.mock("../installation-provider", () => ({
  PluginInstallationProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("../surface-error-boundary", () => ({
  SurfaceErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("../theme", () => ({ toPluginTheme: () => ({ colors: { text: "#fff" } }) }));
vi.mock("../platform", () => ({ resolvePluginPlatform: () => "web" }));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: { create: () => ({ unavailable: {} }) },
  withUnistyles: <T,>(component: T) => component,
}));

import { PluginTimelineItemView } from "./view";

const baseItem: PluginTimelineStreamItem = {
  kind: "plugin",
  id: "plugin-row-1",
  pluginId: "reports",
  pluginItemId: "report-1",
  itemKind: "report",
  version: 1,
  data: { label: "Ready" },
  timestamp: new Date("2026-12-30T00:00:00.000Z"),
};

function renderView(item: PluginTimelineStreamItem) {
  const container = document.createElement("div");
  const root = createRoot(container);
  return {
    container,
    root,
    render: () =>
      root.render(<PluginTimelineItemView serverId="host-1" agentId="agent-1" item={item} />),
  };
}

function renderer(
  schema: RendererSchema,
  onProps: (props: PluginTimelineItemProps) => void = () => undefined,
): NonNullable<typeof installed.plugin>["timelineRenderers"][number] {
  function Card(props: PluginTimelineItemProps) {
    onProps(props);
    const data = props.item.data;
    const label =
      typeof data === "object" && data !== null && "label" in data ? data.label : "unknown";
    return <Text>{String(label)}</Text>;
  }
  return { kind: "report", version: 1, schema, Component: Card };
}

describe("PluginTimelineItemView upstream Wave249 behavior", () => {
  beforeEach(() => {
    installed.plugin = undefined;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders the unavailable state when the plugin contribution is missing", async () => {
    const view = renderView(baseItem);
    await act(async () => view.render());
    expect(view.container.textContent).toBe("Plugin timeline item unavailable.");
    await act(async () => view.root.unmount());
  });

  it("renders the unavailable state when the renderer kind/version is missing", async () => {
    installed.plugin = {
      timelineRenderers: [renderer({ safeParse: (value) => ({ success: true, data: value }) })],
    };
    const view = renderView({ ...baseItem, itemKind: "missing-kind" });
    await act(async () => view.render());
    expect(view.container.textContent).toBe("Plugin timeline item unavailable.");
    await act(async () => view.root.unmount());
  });

  it("passes the parsed contribution, host, layout, theme, and timestamp to the renderer", async () => {
    let received: PluginTimelineItemProps | undefined;
    installed.plugin = {
      timelineRenderers: [
        renderer({ safeParse: () => ({ success: true, data: { label: "Parsed" } }) }, (props) => {
          received = props;
        }),
      ],
    };
    const view = renderView(baseItem);
    await act(async () => view.render());

    expect(view.container.textContent).toBe("Parsed");
    expect(received).toMatchObject({
      agentId: "agent-1",
      host: { id: "host-1", label: "Synthetic host" },
      layout: { compact: false, platform: "web" },
      item: { type: "plugin", kind: "report", version: 1, data: { label: "Parsed" } },
      timestamp: baseItem.timestamp,
    });
    await act(async () => view.root.unmount());
  });

  it("shows unavailable on schema failure and recovers when the same contribution becomes valid", async () => {
    let valid = false;
    installed.plugin = {
      timelineRenderers: [
        renderer({
          safeParse: (value) => (valid ? { success: true, data: value } : { success: false }),
        }),
      ],
    };
    const view = renderView(baseItem);
    try {
      await act(async () => view.render());
      expect(view.container.textContent).toBe("Plugin timeline item unavailable.");
      valid = true;
      await act(async () => view.render());
      expect(view.container.textContent).toBe("Ready");
    } finally {
      await act(async () => view.root.unmount());
    }
  });
});
