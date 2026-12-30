import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { findSvgIconProblem } from "./icons.js";
import { defineRpc } from "./rpc.js";
import {
  defineTranslations,
  isPluginMessage,
  PluginTranslationRuntime,
  requirePluginText,
} from "./client/translations.js";
import { shallowEqual } from "./client/shallow.js";
import {
  PaseoApiProvider,
  PluginRpcProvider,
  PluginTranslationProvider,
  usePluginRuntimeContextBridge,
} from "./client/host.js";
import { useWorkspace } from "./client/client-state.js";
import { z } from "zod";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createPluginReferenceApi } from "./client/reference-api.js";

function iterable(values: readonly unknown[]): Iterable<unknown> {
  return {
    *[Symbol.iterator]() {
      yield* values;
    },
  };
}
const bridgeInvoke = async () => ({ value: "ok" });
const pluginSubscription = Object.assign(() => {}, {
  release: async () => {},
  ready: Promise.resolve(),
  subscriptionId: null as string | null,
});
const subscribe = () => pluginSubscription;

describe("plugin SDK shallow selection", () => {
  it("handles primitive, null, prototype, and ordinary object differences", () => {
    expect(shallowEqual("same", "same")).toBe(true);
    expect(shallowEqual("left", "right")).toBe(false);
    expect(shallowEqual(null, {})).toBe(false);
    expect(shallowEqual({ value: 1 }, Object.create({ value: 1 }))).toBe(false);
    expect(shallowEqual({ value: 1 }, { value: 2 })).toBe(false);
    expect(shallowEqual({ value: 1 }, { value: 1 })).toBe(true);
  });

  it("compares map entries by key and value identity and iterables by order", () => {
    const shared = { id: "shared" };
    expect(shallowEqual(new Map([["item", shared]]), new Map([["item", shared]]))).toBe(true);
    expect(shallowEqual(new Map([["item", shared]]), new Map([["other", shared]]))).toBe(false);
    expect(shallowEqual(new Map([["item", shared]]), new Map([["item", { id: "shared" }]]))).toBe(
      false,
    );
    expect(shallowEqual(iterable([1, 2]), iterable([1, 2]))).toBe(true);
    expect(shallowEqual(iterable([1, 2]), iterable([2, 1]))).toBe(false);
    expect(shallowEqual(iterable([1]), iterable([1, 2]))).toBe(false);
  });
});

describe("plugin icon validation", () => {
  it("rejects case-insensitive unsafe markup and accepts local xlink references", () => {
    expect(findSvgIconProblem('<SVG ONLOAD="run()"></SVG>')).toBe(
      "event-handler attributes are not allowed",
    );
    expect(findSvgIconProblem('<svg><a XLINK:HREF="#local" /></svg>')).toBeNull();
    expect(findSvgIconProblem('<svg><a href="/local.svg" /></svg>')).toBe(
      "external href references are not allowed",
    );
    expect(findSvgIconProblem('<svg><image href="data:image/svg+xml;base64,abc" /></svg>')).toBe(
      "external href references are not allowed",
    );
  });
});

describe("plugin translation runtime edges", () => {
  it("normalizes plain labels and recognizes messages", () => {
    const messages = defineTranslations({ resources: { en: { title: "Title" } } });
    const message = messages.message("title");

    expect(requirePluginText("  Label  ")).toBe("Label");
    expect(requirePluginText(message)).toBe(message);
    expect(isPluginMessage(message)).toBe(true);
    expect(isPluginMessage({})).toBe(false);
    expect(() => requirePluginText("   ")).toThrow(
      "Plugin label must be a non-empty string or a translation message",
    );
    expect(() => requirePluginText(null)).toThrow(
      "Plugin label must be a non-empty string or a translation message",
    );
  });

  it("handles nested translation resources, locale changes, and stopped runtimes", () => {
    let locale = "en";
    const listeners = new Set<() => void>();
    const source = {
      getLocale: () => locale,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const messages = defineTranslations({
      resources: {
        en: {
          panel: { title: "Title", count_one: "{{count}} item", count_other: "{{count}} items" },
        },
        es: { panel: { title: "Título", count_other: "{{count}} elementos" } },
      },
    });
    const runtime = new PluginTranslationRuntime(source);
    const title = messages.message("panel.title");
    let updates = 0;
    const unsubscribe = runtime.subscribe(() => updates++);

    expect(runtime.resolve("plain text")).toBe("plain text");
    expect(runtime.t(messages, "panel.count", { count: 2 })).toBe("2 items");
    locale = "es";
    for (const listener of listeners) listener();
    expect(updates).toBe(1);
    expect(runtime.resolve(title)).toBe("Título");

    unsubscribe();
    runtime.dispose();
    runtime.dispose();
    const noop = () => undefined;
    expect(() => runtime.subscribe(noop)).toThrow("Plugin translations have stopped");
    expect(() => runtime.resolve(title)).toThrow("Plugin translations have stopped");
  });
});

describe("plugin runtime context failure paths", () => {
  it("requires a client state provider for workspace selector hooks", () => {
    function Probe() {
      return <output>{useWorkspace("workspace", (value) => value.id)}</output>;
    }
    expect(() => renderToStaticMarkup(<Probe />)).toThrow(
      "Plugin state hooks must run inside a plugin host",
    );
  });

  it("can bridge contexts without optional client state", () => {
    const paseo = createPaseoApi(
      new DaemonClient({
        url: "ws://plugin-sdk-runtime.test",
        clientId: "plugin-sdk-runtime-test",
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
    const runtime = new PluginTranslationRuntime({
      getLocale: () => "en",
      subscribe: () => () => undefined,
    });
    const contract = defineRpc({
      name: "runtime.value",
      input: z.object({}),
      output: z.object({ value: z.string() }),
    });
    function Probe() {
      const bridge = usePluginRuntimeContextBridge();
      return bridge(<output>{contract.name}</output>);
    }
    const html = renderToStaticMarkup(
      <PaseoApiProvider paseo={pluginPaseo}>
        <PluginRpcProvider invoke={bridgeInvoke} subscribe={subscribe}>
          <PluginTranslationProvider runtime={runtime}>
            <Probe />
          </PluginTranslationProvider>
        </PluginRpcProvider>
      </PaseoApiProvider>,
    );
    expect(html).toContain("runtime.value");
    runtime.dispose();
    void paseo.dispose();
  });
});
