import { describe, expect, it } from "vitest";
import {
  PluginTranslationRuntime,
  defineTranslations,
  isPluginMessage,
  requirePluginText,
} from "./client/translations.js";

function localeSource(initial = "en") {
  let locale = initial;
  const listeners = new Set<() => void>();
  return {
    getLocale: () => locale,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: string) {
      locale = next;
      for (const listener of listeners) listener();
    },
    listenerCount: () => listeners.size,
  };
}

function resolveUnknown(runtime: PluginTranslationRuntime, value: unknown): string {
  return Reflect.apply(runtime.resolve, runtime, [value]);
}

const messages = defineTranslations({
  resources: {
    en: { greeting: "Hello {{name}}" },
    "zh-CN": { greeting: "你好，{{name}}" },
  },
});

describe("plugin text values", () => {
  it("trims non-empty labels and accepts messages created by defineTranslations", () => {
    const message = messages.message("greeting", { name: "Ada" });

    expect(requirePluginText("  Notes  ")).toBe("Notes");
    expect(requirePluginText(message)).toBe(message);
    expect(isPluginMessage(message)).toBe(true);
    expect(isPluginMessage({})).toBe(false);
    expect(isPluginMessage("Notes")).toBe(false);
  });

  it.each([undefined, null, "", "   ", 42, {}, { [Symbol.toStringTag]: "PluginMessage" }])(
    "rejects invalid plugin label %j",
    (value) => {
      expect(() => requirePluginText(value)).toThrow(
        "Plugin label must be a non-empty string or a translation message",
      );
    },
  );
});

describe("plugin translation runtime", () => {
  it("resolves a message for the active locale and notifies subscribers", () => {
    const source = localeSource();
    const runtime = new PluginTranslationRuntime(source);
    const message = messages.message("greeting", { name: "Ada" });
    let updates = 0;
    const unsubscribe = runtime.subscribe(() => updates++);

    expect(runtime.resolve(message)).toBe("Hello Ada");
    source.set("zh-CN");
    expect(runtime.resolve(message)).toBe("你好，Ada");
    expect(runtime.locale).toBe("zh-CN");
    expect(updates).toBe(1);

    unsubscribe();
    runtime.dispose();
    expect(source.listenerCount()).toBe(0);
    expect(() => runtime.resolve(message)).toThrow("translations have stopped");
  });

  it("returns literal strings unchanged and rejects messages from outside the runtime", () => {
    const runtime = new PluginTranslationRuntime(localeSource());

    expect(runtime.resolve("literal")).toBe("literal");
    const foreignMessage = Object.freeze({});
    expect(() => resolveUnknown(runtime, foreignMessage)).toThrow(
      "Plugin labels must use messages.message()",
    );
    runtime.dispose();
  });
});
