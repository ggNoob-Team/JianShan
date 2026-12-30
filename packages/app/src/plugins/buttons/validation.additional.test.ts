import { describe, expect, it } from "vitest";
import type { PluginButton, PluginText } from "@getpaseo/plugin/client";
import { requireButtonId, validateButton } from "./validation";

const icon = "Sparkles";
const validation = { parseIcon: (value: string) => value };
const resolve = (value: PluginText): string => (typeof value === "string" ? value : "resolved");

describe("plugin button validation", () => {
  it("normalizes valid button labels and nested menu defaults", () => {
    const button: PluginButton = {
      title: "  Run  ",
      label: "  Go  ",
      icon,
      behavior: {
        kind: "menu",
        items: [
          { kind: "separator", id: "separator" },
          {
            id: "run",
            kind: "item",
            title: "  Run now  ",
            behavior: { kind: "action", onPress() {} },
          },
        ],
      },
    };

    expect(validateButton(button, validation, resolve)).toMatchObject({
      title: "Run",
      label: "Go",
      visible: true,
      disabled: false,
      behavior: {
        kind: "menu",
        items: [
          { kind: "separator", id: "separator" },
          { id: "run", kind: "item", title: "Run now", visible: true, disabled: false },
        ],
      },
    });
  });

  it.each(["Run", "1run", "run_now", ""])("rejects invalid button id %s", (id) => {
    expect(() => requireButtonId(id)).toThrow(`Invalid plugin button id: ${id}`);
  });

  it("rejects duplicate menu items and empty resolved titles", () => {
    const duplicate: PluginButton = {
      title: "Run",
      icon,
      behavior: {
        kind: "menu",
        items: [
          { kind: "separator", id: "same" },
          { kind: "separator", id: "same" },
        ],
      },
    };
    expect(() => validateButton(duplicate, validation, resolve)).toThrow(
      "Duplicate plugin button menu item: same",
    );

    const emptyTitle: PluginButton = {
      title: "Run",
      icon,
      behavior: { kind: "action", onPress() {} },
    };
    expect(() => validateButton({ ...emptyTitle, title: "   " }, validation, resolve)).toThrow(
      "Plugin button needs title",
    );
  });
});
