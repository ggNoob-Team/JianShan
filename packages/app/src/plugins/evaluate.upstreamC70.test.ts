/** @vitest-environment jsdom */
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPluginReferenceApi,
  PluginTranslationRuntime,
  searchPluginAttachments,
} from "@getpaseo/plugin/client/host";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { createActionRegistry, createActionScopeStore } from "@/actions";
import { createKeybindingRegistry } from "@/keyboard";
import { darkTheme } from "@/styles/theme";
import { createPluginWorkspaceSnapshot } from "./client-state/snapshots";
import { runPluginClientBundle, type PluginClientRuntime } from "./evaluate";
import { createPluginHosts, type PluginHostsSource } from "./hosts";
import { createMutableServerChannel, createServerPaseoApi } from "./server-channel";
import { connectPluginShortcuts } from "./shortcuts/connect";
import { createSidebarViewSelectionStore } from "./sidebar-view/selection";
import { createPluginSubscribe } from "./subscriptions";
import { transformTimelineItem } from "./timeline/model";
import type { InstalledPlugin } from "./types";

vi.mock("@/attachments/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/attachments/service")>()),
  garbageCollectAttachments: vi.fn(async () => undefined),
}));
const serverId = "desk";
const pluginId = "notebook";
const releases = new Set<() => Promise<void>>();
afterEach(async () => {
  cleanup();
  for (const release of releases) await release();
  releases.clear();
});

// Every installation has its own offline host registry. There is deliberately no transport.
function fixture() {
  const lifetime = new AbortController();
  const channel = createMutableServerChannel(serverId);
  const paseo = createServerPaseoApi({ channel, signal: lifetime.signal });
  const refresh = new Set<() => void>();
  let hosts = [{ serverId, label: "Desk" }];
  const source: PluginHostsSource = {
    getHosts: () => hosts,
    getSnapshot: () => null,
    subscribeHostList(listener) {
      refresh.add(listener);
      return () => {
        refresh.delete(listener);
      };
    },
    subscribeAll: () => () => undefined,
  };
  const i18n = new PluginTranslationRuntime({
    getLocale: () => "en",
    subscribe: () => () => undefined,
  });
  const openScreen = vi.fn<PluginClientRuntime["openScreen"]>();
  const openSettings = vi.fn<PluginClientRuntime["openSettings"]>();
  const write = vi.fn(async (_key: string, _selection: string) => undefined);
  const sidebarViewStore = createSidebarViewSelectionStore({
    getItem: async () => null,
    setItem: write,
  });
  const navigation = {
    openAgent: vi.fn(),
    openWorkspace: vi.fn(),
    openTerminal: vi.fn(),
    openProject: vi.fn(),
  };
  const invoke = vi.fn<InstalledPlugin["invoke"]>();
  const runtime: PluginClientRuntime = {
    i18n,
    lifetimeSignal: lifetime.signal,
    sidebarViewStore,
    hosts: createPluginHosts(source, lifetime.signal),
    paseo: createPluginReferenceApi({
      paseo,
      resolveHost: () => paseo,
      readProject: () => null,
      navigation,
    }),
    openSettings,
    openScreen,
    openSurface: vi.fn(),
    openPanel: vi.fn(),
    composers: () => [],
    rpc: async () => {
      throw new Error("No transport");
    },
    subscribe: () => {
      throw new Error("No stream");
    },
    workspaceLayout: (workspaceId) => ({
      workspaceId,
      open: vi.fn(),
      focus: vi.fn(),
      move: vi.fn(),
      close: vi.fn(),
      closePane: vi.fn(),
      explorer: { show: vi.fn(), hide: vi.fn(), toggle: vi.fn() },
      subscribe: () => () => undefined,
      get: () => ({
        panes: [],
        tabs: [],
        activePaneId: null,
        focusedPaneId: null,
        focusedTabId: null,
        explorer: { visible: false, activeTabId: null },
      }),
    }),
    playAudio: vi.fn(),
    addHeaderButton: vi.fn(),
    addComposerPill: vi.fn(),
  };
  const queryClient = new QueryClient();
  const loaded: InstalledPlugin[] = [];
  releases.add(async () => {
    for (const plugin of loaded) await plugin.cleanup();
    lifetime.abort();
    channel.dispose();
    queryClient.clear();
  });
  function load(body: string, onChange = () => {}) {
    const clientBundle = `(require => ({default(plugin){ const Component=()=>null; ${body}\n return ()=>{}; }}))`;
    const result = runPluginClientBundle({ serverId, pluginId }, clientBundle, runtime, onChange);
    const installed: InstalledPlugin = {
      ...result,
      serverId,
      clientBundle,
      paseo,
      lifetime,
      locale: "en",
      i18n,
      queryClient,
      invoke,
      subscribe: createPluginSubscribe({ channel, pluginId, lifetime: lifetime.signal }),
    };
    loaded.push(installed);
    return installed;
  }
  function setHosts(next: typeof hosts) {
    hosts = next;
    for (const update of refresh) update();
  }
  return {
    runtime,
    load,
    setHosts,
    refresh,
    openScreen,
    openSettings,
    navigation,
    write,
    sidebarViewStore,
    invoke,
    lifetime,
  };
}

describe("offline client installation", () => {
  it("renders the live host picker supplied to a bundle and detaches it with the installation", async () => {
    const host = fixture();
    const plugin = host.load(`
    const {useHosts}=require("@getpaseo/plugin/client");
    const {jsx}=require("react/jsx-runtime");
    const React=require("react");
    plugin.addScreen({id:" choose ",title:params=>"Choose for "+params.task,Component:React.memo(function Picker({params,openScreen}){
      return jsx("nav",{children:useHosts().map(h=>jsx("button",{children:h.label+" / "+h.status,onClick:()=>openScreen({screenId:"log",params:{host:h.serverId,task:params.task}})},h.serverId))});
    })});
  `);
    const [picker] = plugin.surfaces;
    const props: PluginScreenProps = {
      theme: { colors: darkTheme.colors },
      host: { id: serverId, label: "Desk" },
      layout: { compact: false, platform: "web" },
      params: { task: "review" },
      openScreen: host.openScreen,
    };
    if (typeof picker.title !== "function") throw new Error("Expected a parameterized title");
    expect(picker.title(props.params)).toBe("Choose for review");
    render(createElement(picker.Component, props));
    expect(screen.getByRole("button").textContent).toBe("Desk / offline");
    act(() => host.setHosts([{ serverId: "build", label: "Builder" }]));
    expect(screen.queryByText("Desk / offline")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Builder / offline" }));
    expect(host.openScreen).toHaveBeenCalledExactlyOnceWith({
      screenId: "log",
      params: { host: "build", task: "review" },
    });
    await plugin.cleanup();
    host.lifetime.abort();
    expect(plugin.surfaces).toEqual([]);
    expect(host.refresh.size).toBe(0);
    act(() => host.setHosts([{ serverId: "somewhere", label: "Another host" }]));
    expect(host.runtime.hosts.getSnapshot()).toEqual([
      { serverId: "build", label: "Builder", status: "offline" },
    ]);
  });
  it("activates a skipped action's replacement through the live shortcut registry, then withdraws and reinstalls it", async () => {
    const host = fixture();
    const listeners = new Set<() => void>();
    const plugin = host.load(
      `
    const drop=plugin.addAction({id:"note.open",title:"Modern",context:"editor"});
    plugin.addKeybinding({action:"note.open",combo:"Mod+K"});
    plugin.addCommandCenterItem({id:"show",action:"note.open"});
    drop();drop();
    let undo=null, revision=0;
    plugin.addCommandCenterItem({id:"mode",title:" Toggle notes ",keywords:["  "," write "],icon:"Blocks",context:"global",onSelect(){
      if(undo){undo();undo=null;return;}
      const generation=String(++revision);
      const removeAction=plugin.addAction({id:" note.open ",title:" Notes ",context:"global",run({openScreen}){ openScreen({screenId:"notes",params:{generation}}); }});
      const removeKey=plugin.addKeybinding({action:"note.open",combo:" Mod+Shift+K ",when:{scope:" notes.list "}});
      const removeRow=plugin.addCommandCenterItem({id:"show",action:" note.open ",keywords:[" local "," "]});
      undo=()=>{removeRow();removeKey();removeAction();};
    }});
  `,
      () => {
        for (const listener of listeners) listener();
      },
    );
    expect(plugin.keybindings).toEqual([]);
    expect(plugin.actions).toEqual([]);
    expect(plugin.commandCenterItems.map((row) => [row.id, row.keywords])).toEqual([
      ["mode", ["write"]],
    ]);
    const [toggle] = plugin.commandCenterItems;
    if ("action" in toggle || toggle.context !== "global")
      throw new Error("Expected global mode selector");
    const context = { ...host.runtime, context: "global" as const };
    const scopes = createActionScopeStore();
    const actions = createActionRegistry({ scopes });
    const keybindings = createKeybindingRegistry({ actions, scopes });
    const disconnect = connectPluginShortcuts({
      actions,
      keybindings,
      plugins: {
        getSnapshot: () => [plugin],
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      },
      run(_installation, action) {
        if (action.context !== "global" || !action.run)
          throw new Error("Expected a runnable action");
        return action.run(context);
      },
    });
    const id = "plugin-notebook/note.open";
    try {
      await toggle.onSelect(context);
      expect(plugin.commandCenterItems[1]).toEqual({
        id: "show",
        action: "note.open",
        keywords: ["local"],
      });
      expect(actions.getAction(id)).toMatchObject({ owners: [serverId], title: "Notes" });
      expect(keybindings.getBinding(id)).toMatchObject({
        actionId: id,
        combo: "Mod+Shift+K",
        when: { scope: "plugin-notebook/notes.list" },
      });
      actions.dispatch(id);
      expect(host.openScreen).toHaveBeenCalledExactlyOnceWith({
        screenId: "notes",
        params: { generation: "1" },
      });
      await toggle.onSelect(context);
      expect(actions.getAction(id)).toBeNull();
      expect(keybindings.getBinding(id)).toBeNull();
      await toggle.onSelect(context);
      actions.dispatch(id);
      expect(host.openScreen).toHaveBeenLastCalledWith({
        screenId: "notes",
        params: { generation: "2" },
      });
      await plugin.cleanup();
      expect(actions.getAction(id)).toBeNull();
      expect(keybindings.getBindings()).toEqual([]);
    } finally {
      disconnect();
    }
  });
  it("routes workspace slash arguments and notification payloads independently and allows a command to replace itself", async () => {
    const host = fixture();
    const plugin = host.load(`
    const remove=plugin.addSlashCommand({name:" locate ",description:" Locate issue ",argumentHint:" number ",context:"workspace",onSubmit({workspace,args,openScreen}){
      openScreen({screenId:"issue",params:{workspace:workspace.id,number:args}});
      remove();
      plugin.addSlashCommand({name:"locate",description:"Repeat",argumentHint:"",context:"workspace",onSubmit({openSettings}){openSettings("recent");}});
    }});
    const once=plugin.onNotificationOpen(({event,navigation})=>{if(event.data?.agent){navigation.openAgent({agentId:event.data.agent,focusHost:true});once();}});
  `);
    const workspace = createPluginWorkspaceSnapshot(
      {
        id: "docs",
        workspaceDirectory: "/docs",
        projectId: null,
        projectDisplayName: null,
        projectRootPath: null,
        projectKind: null,
        workspaceKind: "directory",
        status: "done",
        statusEnteredAt: null,
        createdAt: null,
        lastUserMessageAt: null,
        name: "Docs",
        archivingAt: null,
        diffStat: null,
        scripts: [],
      },
      serverId,
    );
    const commandContext = {
      ...host.runtime,
      context: "workspace" as const,
      workspace,
      workspaceLayout: host.runtime.workspaceLayout(workspace.id),
      openPanel: vi.fn(),
      args: "37",
    };
    const [locate] = plugin.clientSlashCommands;
    if (locate.context !== "workspace") throw new Error("Expected workspace command");
    expect(locate).toMatchObject({
      name: "locate",
      description: "Locate issue",
      argumentHint: "number",
    });
    await locate.onSubmit(commandContext);
    expect(host.openScreen).toHaveBeenCalledExactlyOnceWith({
      screenId: "issue",
      params: { workspace: "docs", number: "37" },
    });
    const [repeat] = plugin.clientSlashCommands;
    if (repeat.context !== "workspace") throw new Error("Expected workspace command");
    await repeat.onSubmit(commandContext);
    expect(host.openSettings).toHaveBeenCalledExactlyOnceWith("recent");
    await plugin.notificationOpenHandlers[0]({
      ...host.runtime,
      navigation: host.navigation,
      event: { type: "opened", notificationId: "n", data: { agent: "agent-37" } },
    });
    expect(host.navigation.openAgent).toHaveBeenCalledExactlyOnceWith({
      agentId: "agent-37",
      focusHost: true,
    });
    expect(plugin.notificationOpenHandlers).toEqual([]);
    await plugin.cleanup();
    expect(plugin.clientSlashCommands).toEqual([]);
  });
  it("retries a failed sidebar write, rejects foreign views and stops reporting changes after release", async () => {
    const host = fixture();
    await host.sidebarViewStore.load();
    const plugin = host.load(`
    plugin.addSidebarView({id:"tasks",title:"Tasks",Component});
    plugin.sidebarView.subscribe(()=>plugin.openSettings(plugin.sidebarView.isActive("tasks")?"tasks":"home"));
    plugin.addAction({id:"activate",title:"Activate",context:"global",run:()=>plugin.sidebarView.select("tasks")});
    plugin.addAction({id:"external",title:"Foreign",context:"global",run:()=>plugin.sidebarView.select("foreign")});
  `);
    const run = async (id: string) => {
      const action = plugin.actions.find((a) => a.id === id);
      if (action?.context !== "global" || !action.run) throw new Error("Missing global action");
      await action.run({ ...host.runtime, context: "global" });
    };
    await expect(run("external")).rejects.toThrow(
      'Sidebar view "foreign" is not registered by this plugin',
    );
    expect(host.write).not.toHaveBeenCalled();
    host.write.mockRejectedValueOnce(new Error("Storage locked"));
    await expect(run("activate")).rejects.toThrow("Storage locked");
    expect(host.sidebarViewStore.getSnapshot().state).toEqual({
      status: "ready",
      selection: "default",
    });
    expect(host.openSettings).not.toHaveBeenCalled();
    await run("activate");
    expect(host.write).toHaveBeenLastCalledWith("sidebar.view", "notebook/tasks");
    expect(host.openSettings).toHaveBeenCalledExactlyOnceWith("tasks");
    await plugin.cleanup();
    await host.sidebarViewStore.setSelection("default");
    expect(host.openSettings.mock.calls).toEqual([["tasks"]]);
  });
  it("runs only a supported timeline transformer and validates its versioned payload through the registered schema", async () => {
    const host = fixture();
    const plugin = host.load(`
    const {z}=require("zod");
    plugin.addTimelineTransformer({id:"summary",query:{itemType:"future_message"},transform(){throw new Error("unsupported");}});
    plugin.addTimelineTransformer({id:"summary",query:{itemType:"assistant_message"},transform({phase,item}){if(phase==="complete")return {items:[{type:"plugin",kind:"summary",version:2,data:{title:item.text}}]};}});
    plugin.addTimelineRenderer({kind:"summary",version:1,schema:z.string(),Component});
    plugin.addTimelineRenderer({kind:"summary",version:2,schema:z.object({title:z.string().min(1)}),Component});
  `);
    const input = {
      plugins: [plugin],
      sourceId: "reply",
      item: { type: "assistant_message" as const, text: "Build passed" },
    };
    expect(transformTimelineItem({ ...input, phase: "streaming" })).toBeUndefined();
    const result = transformTimelineItem({ ...input, phase: "complete" });
    expect(result).toEqual([
      {
        type: "plugin",
        pluginId,
        id: "reply/0",
        kind: "summary",
        version: 2,
        data: { title: "Build passed" },
      },
    ]);
    const [legacy, current] = plugin.timelineRenderers;
    expect(legacy.schema.safeParse(result?.[0].data).success).toBe(false);
    expect(current.schema.parse(result?.[0].data)).toEqual({ title: "Build passed" });
    await plugin.cleanup();
    expect(transformTimelineItem({ ...input, phase: "complete" })).toBeUndefined();
    expect(plugin.timelineRenderers).toEqual([]);
  });
  it("routes attachment search to the trimmed RPC and accepts a corrected response after a schema failure", async () => {
    const host = fixture();
    const plugin = host.load(`
    const {z}=require("zod");
    plugin.addAttachmentSource({id:" docs ",title:" Find docs ",icon:" Book ",pickerTitle:" Documents ",searchPlaceholder:" Path ",search:{name:" docs.search ",input:z.object({query:z.string()}),output:z.object({items:z.array(z.unknown())})}});
  `);
    const [source] = plugin.attachmentSources;
    expect(source).toMatchObject({
      id: "docs",
      title: "Find docs",
      pickerTitle: "Documents",
      searchPlaceholder: "Path",
      icon: "Book",
    });
    const hit = {
      id: "d1",
      identifier: "DOC-1",
      title: "Setup",
      url: "https://docs.invalid/setup",
      text: "Install locally",
      resourceType: "guide",
    };
    host.invoke
      .mockResolvedValueOnce({ items: [{ ...hit, url: "not a url" }] })
      .mockResolvedValueOnce({ items: [hit] });
    await expect(searchPluginAttachments(source, host.invoke, "install")).rejects.toMatchObject({
      issues: [expect.objectContaining({ path: ["items", 0, "url"] })],
    });
    await expect(searchPluginAttachments(source, host.invoke, "setup")).resolves.toEqual({
      items: [hit],
    });
    expect(host.invoke.mock.calls).toEqual([
      ["docs.search", { query: "install" }],
      ["docs.search", { query: "setup" }],
    ]);
    await plugin.cleanup();
    expect(plugin.attachmentSources).toEqual([]);
  });
  it("retains compatible panel placements, copies file selectors and replaces the registration after removal", async () => {
    const host = fixture();
    const plugin = host.load(`
   const {z}=require("zod"); const files={extensions:["log"],filenames:["Makefile"],future:true};
   plugin.addFilePanel({id:"log",title:" Log ",icon:"Book",files,minWidth:288,Component});
   files.extensions.push("bin");files.filenames[0]="other";
   plugin.addWorkspacePanel({id:"task",title:"Future",icon:"Book",locations:["floating"],Component});
   const remove=plugin.addWorkspacePanel({id:"task",title:"Issue",icon:"Book",locations:["workspace"],Component});
   plugin.addAction({id:"upgrade",title:"Upgrade",context:"global",run(){remove();plugin.addAgentPanel({id:"task",title:" Agent issue ",icon:"Book",locations:["explorer","floating"],minWidth:321,params:z.object({ticket:z.number().int()}),identity:params=>params.agentId+":"+params.ticket,Component});}});
  `);
    expect(plugin.filePanels[0]).toMatchObject({
      id: "log",
      files: { extensions: ["log"], filenames: ["Makefile"] },
      minWidth: 288,
    });
    expect(plugin.workspacePanels.map((panel) => panel.context)).toEqual(["workspace"]);
    const [upgrade] = plugin.actions;
    if (upgrade.context !== "global" || !upgrade.run) throw new Error("Expected upgrade action");
    await upgrade.run({ ...host.runtime, context: "global" });
    const [panel] = plugin.workspacePanels;
    if (panel.context !== "agent") throw new Error("Expected agent panel");
    expect(panel).toMatchObject({
      id: "task",
      title: "Agent issue",
      locations: ["explorer"],
      minWidth: 321,
    });
    expect(panel.paramsSchema?.safeParse({ ticket: "37" }).success).toBe(false);
    expect(panel.identity?.({ agentId: "a", ticket: 37 })).toBe("a:37");
    await plugin.cleanup();
    expect(plugin.filePanels).toEqual([]);
    expect(plugin.workspacePanels).toEqual([]);
  });
  it("rejects malformed registrations before publication and reloads the corrected installation", async () => {
    const host = fixture();
    const changed = vi.fn();
    expect(() => runPluginClientBundle({ serverId, pluginId }, "({})", host.runtime)).toThrow(
      "Plugin notebook client bundle is not executable",
    );
    expect(() =>
      host.load(
        `plugin.addAction({id:"open",title:"Open",context:"global"});plugin.addKeybinding({action:"open",combo:"Mod+K",when:["global"]});`,
        changed,
      ),
    ).toThrow("Keybinding open: when supports only scope");
    expect(changed).not.toHaveBeenCalled();
    const plugin = host.load(
      `
   const item={id:" launch ",title:" Launch ",Component};
   plugin.addNewWorkspaceItem(item);plugin.addSidebarFooterIcon(item);plugin.addSidebarHeaderItem(item);
   plugin.addComposerPillItem(item);plugin.addWorkspaceRowBadgeItem({...item,icon:" Blocks "});
   plugin.addSettingsScreen({...item,icon:"Blocks"});
   plugin.addAction({id:"open",title:"Open",context:"global",run:()=>plugin.openSettings("launch")});
   plugin.addKeybinding({action:"open",combo:"Mod+K",when:{scope:"editor"}});
  `,
      changed,
    );
    expect(plugin.sidebarItems.footer).toMatchObject([
      { id: "launch", title: "Launch", presentation: "icon" },
    ]);
    expect(plugin.sidebarItems.header.map((item) => item.id)).toEqual(["launch"]);
    expect(plugin.workspaceRowBadgeItems).toMatchObject([
      { id: "launch", icon: "Blocks", title: "Launch" },
    ]);
    expect(plugin.settingsScreens.map((item) => item.id)).toEqual(["launch"]);
    expect(plugin.composerPillItems.map((item) => item.title)).toEqual(["Launch"]);
    expect(plugin.newWorkspaceItems.map((item) => item.id)).toEqual(["launch"]);
    expect(plugin.keybindings).toEqual([
      { id: "open", action: "open", combo: "Mod+K", scope: "editor" },
    ]);
    await plugin.cleanup();
    expect(changed).toHaveBeenCalledTimes(8);
    expect([
      plugin.newWorkspaceItems,
      plugin.settingsScreens,
      plugin.composerPillItems,
      plugin.workspaceRowBadgeItems,
      plugin.sidebarItems.header,
      plugin.sidebarItems.footer,
      plugin.actions,
      plugin.keybindings,
    ]).toEqual([[], [], [], [], [], [], [], []]);
  });
});
