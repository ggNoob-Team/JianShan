// @vitest-environment jsdom
import type { PluginTheme } from "@getpaseo/plugin";
import { describe, expect, it } from "vitest";
import { mountEditor } from "../../../plugin-examples/markdown-panel/client/web.js";

const theme = {
  colors: {
    surface0: "#101010",
    surface1: "#202020",
    surface2: "#303030",
    border: "#404040",
    foreground: "#f0f0f0",
    foregroundMuted: "#b0b0b0",
    accent: "#66aaff",
    accentForeground: "#000000",
    statusSuccess: "#00aa66",
    statusWarning: "#cc9900",
    statusDanger: "#dd3355",
  },
} satisfies PluginTheme;

describe("markdown-panel example editor adapter", () => {
  it("does not mount an editor without a web parent", () => {
    expect(mountEditor(null, "# Title", theme, () => {})).toBeNull();
  });

  it("mounts CodeMirror, applies host text without reporting an edit, and destroys cleanly", () => {
    const parent = document.createElement("div");
    const changes: string[] = [];
    const editor = mountEditor(parent, "# Initial", theme, (text: string) => changes.push(text));

    expect(editor).not.toBeNull();
    expect(parent.querySelector(".cm-editor")).not.toBeNull();
    expect(parent.querySelector(".cm-content")?.textContent).toBe("# Initial");

    editor?.setText("## Replaced");

    expect(parent.querySelector(".cm-content")?.textContent).toBe("## Replaced");
    expect(changes).toEqual([]);

    editor?.destroy();
    expect(parent.querySelector(".cm-editor")).toBeNull();
  });
});
