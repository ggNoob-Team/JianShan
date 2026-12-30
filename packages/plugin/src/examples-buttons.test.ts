import type { PluginText } from "@getpaseo/plugin";
import type {
  PluginButton,
  PluginButtonRegistration,
  PluginClientContext,
  PluginI18n,
} from "@getpaseo/plugin/client";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createPluginReferenceApi } from "./client/reference-api.js";
import { afterAll, describe, expect, it } from "vitest";
import { createButtonExamples } from "../../../plugin-examples/buttons/client/examples.js";

interface Registration {
  kind: "header" | "composer";
  contribution: {
    id: string;
    workspaceId: string;
    agentId?: string;
    button: PluginButton<PluginText>;
  };
  registration: PluginButtonRegistration;
  removed: boolean;
}

const paseo = createPaseoApi(
  new DaemonClient({
    url: "ws://plugin-buttons.test",
    clientId: "plugin-buttons-test",
    reconnect: { enabled: false },
  }),
);
const pluginPaseo = createPluginReferenceApi({
  paseo,
  resolveHost: () => paseo,
  readProject: () => null,
  navigation: {
    openWorkspace: () => {},
    openAgent: () => {},
    openProject: () => {},
    openTerminal: () => {},
  },
});
const translations: PluginI18n = {
  locale: "en",
  t: () => "",
};

afterAll(async () => {
  await paseo.dispose();
});

const pluginSubscription = Object.assign(() => {}, {
  release: async () => {},
  ready: Promise.resolve(),
  subscriptionId: null as string | null,
});
const subscribe = () => pluginSubscription;

function createClient(registrations: Registration[]): PluginClientContext {
  const addButton = (
    kind: Registration["kind"],
    contribution: Registration["contribution"],
  ): PluginButtonRegistration => {
    let current = contribution.button;
    let entry: Registration;
    const registration: PluginButtonRegistration = {
      update(patch) {
        if (entry.removed) return;
        current = { ...current, ...patch };
        contribution.button = current;
      },
      remove() {
        entry.removed = true;
      },
    };
    entry = { kind, contribution, registration, removed: false };
    registrations.push(entry);
    return registration;
  };

  return {
    i18n: translations,
    paseo: pluginPaseo,
    playAudio: async () => {},
    rpc: async () => {
      throw new Error("RPC is not used by the buttons example");
    },
    openSettings: () => {},
    openScreen: () => {},
    openSurface: () => {},
    openPanel: () => {},
    composers: () => [],
    subscribe,
    addSettingsScreen: () => () => {},
    addScreen: () => () => {},
    sidebarView: {
      isActive: () => false,
      select: async () => {},
      selectDefault: async () => {},
      toggle: async () => {},
      subscribe: () => () => {},
    },
    addSidebarView: () => () => {},
    addSidebarHeaderItem: () => () => {},
    addSidebarFooterIcon: () => () => {},
    addSidebarFooterItem: () => () => {},
    addAgentPanel: () => () => {},
    addWorkspaceRowBadgeItem: () => () => {},
    addWorkspacePanel: () => () => {},
    addAction: () => () => {},
    addKeybinding: () => () => {},
    addCommandCenterItem: () => () => {},
    addSlashCommand: () => () => {},
    addComposerPillItem: () => () => {},
    addAttachmentSource: () => () => {},
    addComposerItem: () => () => {},
    addNewWorkspaceItem: () => () => {},
    addTheme: () => () => {},
    addFilePanel: () => () => {},
    addChatFooterItem: () => () => {},
    onNotificationOpen: () => () => {},
    workspaceLayout: (workspaceId) => ({
      workspaceId,
      open: () => ({ tabId: "stub-tab", paneId: null }),
      focus: () => {},
      close: () => {},
      move: () => ({ tabId: "stub-tab", paneId: null }),
      closePane: () => {},
      explorer: { show: () => {}, hide: () => {}, toggle: () => {} },
      get: () => ({
        panes: [],
        tabs: [],
        focusedPaneId: null,
        focusedTabId: null,
        explorer: { visible: false },
      }),
      subscribe: () => () => {},
    }),
    addTimelineTransformer: () => () => {},
    addTimelineRenderer: () => () => {},
    addHeaderButton(contribution) {
      return addButton("header", contribution);
    },
    addComposerPill(contribution) {
      return addButton("composer", contribution);
    },
    addSurface: () => () => {},
    addSidebarItem: () => () => {},
  };
}

describe("buttons plugin example", () => {
  it("registers action controls with distinct header and composer presentation", () => {
    const registrations: Registration[] = [];
    const examples = createButtonExamples(createClient(registrations), "workspace-1", "agent-1");

    expect(registrations.map(({ kind, contribution }) => [kind, contribution.button])).toEqual([
      [
        "header",
        expect.objectContaining({
          title: "Refresh workspace",
          label: undefined,
          behavior: { kind: "action", onPress: expect.any(Function) },
        }),
      ],
      [
        "composer",
        expect.objectContaining({
          title: "Refresh context",
          label: "Refresh",
          behavior: { kind: "action", onPress: expect.any(Function) },
        }),
      ],
    ]);

    examples.remove();
    expect(registrations.every(({ removed }) => removed)).toBe(true);
  });

  it("switches both registrations to the menu and keeps nested controls actionable", () => {
    const registrations: Registration[] = [];
    const examples = createButtonExamples(createClient(registrations), "workspace-1", "agent-1");

    examples.setMode("menu");

    const [header, composer] = registrations;
    expect(header.contribution.button).toMatchObject({ title: "Workspace tools", label: "Tools" });
    expect(composer.contribution.button).toMatchObject({ title: "Composer tools", label: "Tools" });
    expect(header.contribution.button.behavior).toMatchObject({ kind: "menu" });
    if (header.contribution.button.behavior.kind !== "menu") throw new Error("Expected menu");

    expect(header.contribution.button.behavior.items).toEqual([
      expect.objectContaining({ id: "refresh", title: "Refresh workspace" }),
      { kind: "separator", id: "details-divider" },
      expect.objectContaining({ id: "details", title: "Workspace details" }),
      expect.objectContaining({
        id: "display",
        behavior: expect.objectContaining({ kind: "menu" }),
      }),
      expect.objectContaining({ id: "publish", disabled: true }),
    ]);

    const display = header.contribution.button.behavior.items[3];
    if (display.kind !== "item" || display.behavior.kind !== "menu") {
      throw new Error("Expected display submenu");
    }
    expect(
      display.behavior.items.map((item) => (item.kind === "item" ? item.id : item.id)),
    ).toEqual(["hide", "disable"]);

    examples.setVisible(false);
    examples.setDisabled(true);
    expect(header.contribution.button).toMatchObject({ visible: false, disabled: true });
    expect(composer.contribution.button).toMatchObject({ visible: false, disabled: true });

    examples.remove();
  });
});
