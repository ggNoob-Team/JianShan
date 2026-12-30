import { describe, expect, it } from "vitest";
import {
  DirectoryPluginSourceSchema,
  PluginIdSchema,
  PluginRequirementsSchema,
  PluginSourceSchema,
} from "./plugin-config.js";

describe("plugin configuration schemas", () => {
  it.each(["demo", "my-plugin", "plugin2", "a0"])('accepts plugin id "%s"', (id) => {
    expect(PluginIdSchema.parse(id)).toBe(id);
  });

  it.each(["", "Demo", "-plugin", "plugin_1", "plugin.name", "1plugin"])(
    'rejects plugin id "%s"',
    (id) => {
      expect(PluginIdSchema.safeParse(id).success).toBe(false);
    },
  );

  it("accepts optional Paseo requirements and rejects unknown fields", () => {
    expect(PluginRequirementsSchema.parse({})).toEqual({});
    expect(PluginRequirementsSchema.parse({ paseo: ">=0.14.0" })).toEqual({ paseo: ">=0.14.0" });
  });

  it("parses directory sources and preserves the enabled flag", () => {
    expect(
      DirectoryPluginSourceSchema.parse({
        source: "directory",
        path: "/plugins/demo",
        enabled: false,
      }),
    ).toEqual({ source: "directory", path: "/plugins/demo", enabled: false });
    expect(PluginSourceSchema.parse({ source: "directory", path: "/plugins/demo" })).toEqual({
      source: "directory",
      path: "/plugins/demo",
    });
    expect(
      PluginSourceSchema.parse({ source: "directory", path: "/plugins/demo", extra: true }),
    ).toEqual({
      source: "directory",
      path: "/plugins/demo",
    });
    expect(
      PluginSourceSchema.parse({ source: "directory", path: "/plugins/demo", required: true }),
    ).toEqual({
      source: "directory",
      path: "/plugins/demo",
      required: true,
    });
  });

  it.each([
    { source: "directory", path: "" },
    { source: "npm", path: "/plugins/demo" },
    { source: "directory" },
  ])("rejects invalid plugin source %#", (input) => {
    expect(PluginSourceSchema.safeParse(input).success).toBe(false);
  });
});
