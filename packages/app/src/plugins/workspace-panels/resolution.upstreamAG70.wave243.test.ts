import { createInstance } from "i18next";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { createInstalledPlugin, disposeInstalledPlugin } from "@/test/installed-plugin";
import type { EvaluatedPluginWorkspacePanelContribution } from "../types";
import {
  buildPluginPanelTarget,
  parseRegisteredPluginPanelParams,
  resolvePluginPanelPresentation,
  resolvePluginWorkspacePanel,
  resolveParameterlessPluginPanelTarget,
} from "./resolution";

type WorkspacePanel = Extract<EvaluatedPluginWorkspacePanelContribution, { context: "workspace" }>;
type AgentPanel = Extract<EvaluatedPluginWorkspacePanelContribution, { context: "agent" }>;

function workspacePanelFactory(overrides: Partial<WorkspacePanel> = {}): WorkspacePanel {
  return {
    id: "review",
    title: "Review",
    icon: "Blocks",
    context: "workspace",
    Component() {
      return null;
    },
    locations: ["workspace"],
    ...overrides,
  };
}

function agentPanelFactory(overrides: Partial<AgentPanel> = {}): AgentPanel {
  return {
    id: "review",
    title: "Review",
    icon: "Blocks",
    context: "agent",
    Component() {
      return null;
    },
    locations: ["workspace"],
    ...overrides,
  };
}

const installations: ReturnType<typeof createInstalledPlugin>[] = [];

function plugin(panels: readonly EvaluatedPluginWorkspacePanelContribution[]) {
  const installed = createInstalledPlugin("host-a");
  installed.id = "catalog";
  installed.clientBundle = "memory";
  installed.workspacePanels = [...panels];
  installations.push(installed);
  return installed;
}

afterEach(async () => {
  for (const installed of installations.splice(0)) await disposeInstalledPlugin(installed);
});

it("isolates panel lookup by plugin, context, and target and presents unavailable or blocked states", () => {
  const workspacePanel = workspacePanelFactory();
  const agentPanel = agentPanelFactory();
  const installed = plugin([workspacePanel, agentPanel]);
  const workspaceTarget = {
    kind: "plugin" as const,
    pluginId: "catalog",
    panelId: "review",
    context: "workspace" as const,
  };
  const agentTarget = { ...workspaceTarget, context: "agent" as const, agentId: "agent-a" };

  expect(resolvePluginWorkspacePanel(installed, workspaceTarget)).toBe(workspacePanel);
  expect(resolvePluginWorkspacePanel(installed, agentTarget)).toBe(agentPanel);
  expect(
    resolvePluginWorkspacePanel(plugin([workspacePanelFactory({ id: "other" })]), workspaceTarget),
  ).toBeNull();
  const translator = createInstance();
  const t = translator.t.bind(translator);
  expect(resolvePluginPanelPresentation(null, workspaceTarget, null, t)).toEqual({
    label: "Plugin unavailable",
    tooltip: "This plugin panel is unavailable",
    panel: null,
  });
  expect(resolvePluginPanelPresentation(installed, workspaceTarget, "declined", t)).toMatchObject({
    panel: null,
  });
});

it("validates flat params, preserves idempotent defaults, and rejects invalid agent or nested input", () => {
  const schema = z.object({
    issue: z.string().default("default"),
    page: z.number().int().default(1),
  });
  const workspacePanel = workspacePanelFactory({
    paramsSchema: schema,
    identity: (params) => `${params.issue}:${params.page}`,
  });
  const agentPanel = agentPanelFactory({
    paramsSchema: z.object({ tab: z.string().default("overview") }),
  });

  expect(buildPluginPanelTarget("catalog", workspacePanel, { issue: "ABC" })).toEqual({
    kind: "plugin",
    pluginId: "catalog",
    panelId: "review",
    context: "workspace",
    params: { issue: "ABC", page: 1 },
    identityKey: "ABC:1",
  });
  expect(
    buildPluginPanelTarget("catalog", workspacePanel, { issue: "ABC", nested: { bad: true } }),
  ).toBeNull();
  expect(
    buildPluginPanelTarget("catalog", agentPanel, { agentId: " agent-a ", tab: "details" }),
  ).toEqual({
    kind: "plugin",
    pluginId: "catalog",
    panelId: "review",
    context: "agent",
    agentId: "agent-a",
    params: { tab: "details" },
  });
  expect(buildPluginPanelTarget("catalog", agentPanel, { agentId: "   " })).toBeNull();
  expect(resolveParameterlessPluginPanelTarget("catalog", workspacePanel)?.params).toEqual({
    issue: "default",
    page: 1,
  });
  expect(resolveParameterlessPluginPanelTarget("catalog", agentPanel)).toBeNull();
});

it("parses stored targets with cache stability and fails closed when current schemas reject them", () => {
  const schema = z.object({ issue: z.string() });
  const workspacePanel = workspacePanelFactory({ paramsSchema: schema });
  const target = {
    kind: "plugin" as const,
    pluginId: "catalog",
    panelId: "review",
    context: "workspace" as const,
    params: { issue: "ABC" },
  };

  const first = parseRegisteredPluginPanelParams(workspacePanel, target);
  const second = parseRegisteredPluginPanelParams(workspacePanel, target);
  expect(first).toEqual({ ok: true, context: "workspace", params: { issue: "ABC" } });
  expect(second).toBe(first);
  expect(
    parseRegisteredPluginPanelParams(workspacePanel, { ...target, params: { issue: 42 } }),
  ).toEqual({ ok: false });
});
