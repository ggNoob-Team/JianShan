import { afterAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { defineTranslations } from "./translations.js";
import { defineRpc } from "../rpc.js";
import {
  PluginClientStateProvider,
  PluginRpcProvider,
  PaseoApiProvider,
  PluginTranslationProvider,
  usePluginRuntimeContextBridge,
} from "./host.js";
import { useAgent, useWorkspace, usePluginClientStateSource } from "./client-state.js";
import { usePaseo } from "./paseo-context.js";
import { createPluginReferenceApi } from "./reference-api.js";
import { usePluginRpcContextValue, useRpc } from "./rpc-context.js";
import { PluginTranslationRuntime, usePluginTranslationRuntime } from "./translations.js";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "../contracts.js";

const workspace: PluginWorkspaceSnapshot = {
  id: "workspace-1",
  projectId: "project-1",
  projectDisplayName: "Paseo",
  projectRootPath: "/repo",
  directory: "/repo",
  projectKind: "git",
  kind: "local_checkout",
  name: "main",
  title: null,
  status: "running",
  statusEnteredAt: null,
  archivingAt: null,
  diffStat: { additions: 1, deletions: 2 },
  ref: { kind: "workspace", key: "workspace-1", hostId: "host-1", id: "workspace-1" },
  hostId: "host-1",
  project: { kind: "project", key: "project-1", hostId: "host-1", id: "project-1" },
  pinnedAt: null,
  labels: [],
  background: false,
  branch: "main",
  createdAt: "2026-12-28T00:00:00.000Z",
  lastPromptAt: null,
  parentAgent: null,
  parentWorkspace: null,
  indicator: "running",
  indicatorLabel: null,
  metadata: {},
};
const agent: PluginAgentSnapshot = {
  id: "agent-1",
  workspaceId: workspace.id,
  provider: "codex",
  status: "idle",
  createdAt: "2026-12-28T00:00:00.000Z",
  updatedAt: "2026-12-28T00:00:00.000Z",
  lastActivityAt: "2026-12-28T00:00:00.000Z",
  title: "Tests",
  cwd: "/repo",
  model: "gpt",
  currentModeId: null,
  thinkingOptionId: null,
  requiresAttention: false,
  attentionReason: null,
  parentAgentId: null,
  labels: { suite: "plugin" },
  ref: { kind: "agent", key: "agent-1", hostId: "host-1", id: "agent-1" },
  hostId: "host-1",
  workspace: { kind: "workspace", key: workspace.id, hostId: "host-1", id: workspace.id },
  parentAgent: null,
  backgroundWork: { count: 0 },
  background: false,
  metadata: {},
};

const source = {
  subscribe() {
    return () => {};
  },
  getWorkspace(id: string) {
    return id === workspace.id ? workspace : null;
  },
  getAgent(id: string) {
    return id === agent.id ? agent : null;
  },
  getProject() {
    return null;
  },
  getTerminal() {
    return null;
  },
  getSnapshot() {
    return { workspaces: [workspace], agents: [agent], projects: [], terminals: [] };
  },
};
const paseo = createPaseoApi(
  new DaemonClient({
    url: "ws://plugin-runtime.test",
    clientId: "plugin-runtime-test",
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
afterAll(async () => {
  await paseo.dispose();
});
const contract = defineRpc({
  name: "runtime.echo",
  input: z.object({ value: z.string() }),
  output: z.object({ value: z.string() }),
});
const messages = defineTranslations({ resources: { en: { title: "Plugin" } } });
interface EchoInput {
  value: string;
}

function echoValue(method: string, input: EchoInput): string {
  return `${method}:${input.value}`;
}

function readEchoInput(input: unknown): EchoInput {
  if (
    typeof input === "object" &&
    input !== null &&
    "value" in input &&
    typeof input.value === "string"
  ) {
    return { value: input.value };
  }
  throw new Error("Invalid echo input");
}

async function invoke(method: string, input: unknown) {
  return { value: echoValue(method, readEchoInput(input)) };
}

async function bridgeInvoke() {
  return { value: "ok" };
}

function StateProbe() {
  const selectedWorkspace = useWorkspace(workspace.id, (value) => `${value.name}:${value.status}`);
  const selectedAgent = useAgent(agent.id, (value) => value.title);
  const missing = useAgent("missing", (value) => value.id);
  return <output>{`${selectedWorkspace}|${selectedAgent}|${missing}`}</output>;
}

const pluginSubscription = Object.assign(() => {}, {
  release: async () => {},
  ready: Promise.resolve(),
  subscriptionId: null as string | null,
});
const subscribe = () => pluginSubscription;

function ContextProbe() {
  const api = usePaseo();
  const rpcContext = usePluginRpcContextValue();
  const runtime = usePluginTranslationRuntime();
  const state = usePluginClientStateSource();
  const rpc = useRpc(contract);
  return (
    <output>
      {[
        api === pluginPaseo,
        Boolean(rpcContext),
        runtime.locale,
        Boolean(state),
        Boolean(rpc),
      ].join("|")}
    </output>
  );
}

describe("plugin client runtime contexts", () => {
  it("provides workspace and agent snapshots to selector hooks", () => {
    const html = renderToStaticMarkup(
      <PluginClientStateProvider source={source}>
        <StateProbe />
      </PluginClientStateProvider>,
    );

    expect(html).toContain("main:running|Tests|null");
  });

  it("provides paseo, RPC, translation, and state contexts together", () => {
    const runtime = new PluginTranslationRuntime({
      getLocale: () => "en",
      subscribe: () => () => {},
    });
    const html = renderToStaticMarkup(
      <PaseoApiProvider paseo={pluginPaseo}>
        <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
          <PluginTranslationProvider runtime={runtime}>
            <PluginClientStateProvider source={source}>
              <ContextProbe />
            </PluginClientStateProvider>
          </PluginTranslationProvider>
        </PluginRpcProvider>
      </PaseoApiProvider>,
    );

    expect(html).toContain("true|true|en|true|true");
    runtime.dispose();
  });

  it("throws when a context hook runs outside its contributed surface", () => {
    expect(() => renderToStaticMarkup(<ContextProbe />)).toThrow(
      "usePaseo must run inside a contributed plugin surface",
    );
  });

  it("rebuilds all runtime contexts through the portal bridge", () => {
    const runtime = new PluginTranslationRuntime({
      getLocale: () => "en",
      subscribe: () => () => {},
    });
    function BridgedProbe() {
      const bridge = usePluginRuntimeContextBridge();
      return bridge(<ContextProbe />);
    }
    const html = renderToStaticMarkup(
      <PaseoApiProvider paseo={pluginPaseo}>
        <PluginRpcProvider invoke={bridgeInvoke} subscribe={subscribe}>
          <PluginTranslationProvider runtime={runtime}>
            <PluginClientStateProvider source={source}>
              <BridgedProbe />
            </PluginClientStateProvider>
          </PluginTranslationProvider>
        </PluginRpcProvider>
      </PaseoApiProvider>,
    );

    expect(html).toContain("true|true|en|true|true");
    runtime.dispose();
  });

  it("resolves translated text with the client runtime", () => {
    const runtime = new PluginTranslationRuntime({
      getLocale: () => "en",
      subscribe: () => () => {},
    });
    function TranslationProbe() {
      const active = usePluginTranslationRuntime();
      return <output>{active.t(messages, "title")}</output>;
    }

    expect(
      renderToStaticMarkup(
        <PluginTranslationProvider runtime={runtime}>
          <TranslationProbe />
        </PluginTranslationProvider>,
      ),
    ).toContain("Plugin");
    runtime.dispose();
  });
});
