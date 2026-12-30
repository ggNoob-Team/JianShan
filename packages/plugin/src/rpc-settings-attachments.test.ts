import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  PluginAttachmentItemSchema,
  PluginAttachmentSearchPayloadSchema,
  defineAttachmentSource,
  defineRpc,
  defineSettings,
  settingsRpc,
} from "./index.js";
import { callPluginRpc } from "./rpc.js";

function defineSettingsAtRuntime(input: object) {
  return Reflect.apply(defineSettings, undefined, [input]);
}

const contract = defineRpc({
  name: "  notes.lookup ",
  input: z.object({ query: z.string().min(1) }),
  output: z.object({ count: z.number().int() }),
});

describe("plugin RPC definitions", () => {
  it("trims valid names and validates both sides of an invocation", async () => {
    const calls: Array<{ method: string; input: unknown }> = [];
    const result = await callPluginRpc(
      contract,
      async (method, input) => {
        calls.push({ method, input });
        return { count: 2 };
      },
      { query: "SDK" },
    );

    expect(calls).toEqual([{ method: "notes.lookup", input: { query: "SDK" } }]);
    expect(result).toEqual({ count: 2 });
  });

  it.each(["", " Notes", "notes lookup", "Notes.lookup", "notes/lookup"])(
    "rejects invalid RPC name %j",
    (name) => {
      expect(() => defineRpc({ name, input: z.string(), output: z.string() })).toThrow(
        "Invalid plugin RPC method",
      );
    },
  );

  it("passes wire input through and validates the returned payload", async () => {
    const invoked: unknown[] = [];
    await expect(
      callPluginRpc(
        contract,
        async (_method, input) => {
          invoked.push(input);
          return { count: 0 };
        },
        { query: "SDK" },
      ),
    ).resolves.toEqual({ count: 0 });
    expect(invoked).toEqual([{ query: "SDK" }]);
  });

  it("rejects output that does not satisfy the declared schema", async () => {
    await expect(
      callPluginRpc(contract, async () => ({ count: "two" }), { query: "SDK" }),
    ).rejects.toBeInstanceOf(z.ZodError);
  });
});

describe("plugin settings definitions", () => {
  it("accepts host settings with a positive safe integer version", () => {
    const migrate = (values: unknown, fromVersion: number) => ({ values, fromVersion });
    const definition = defineSettings({
      id: "editor_preferences-v2",
      scope: "host",
      version: 2,
      schema: z.object({ theme: z.enum(["light", "dark"]) }),
      migrate,
    });

    expect(definition.id).toBe("editor_preferences-v2");
    expect(definition.migrate).toBe(migrate);
  });

  it.each([
    { id: "Uppercase", scope: "host", version: 1 },
    { id: "has space", scope: "host", version: 1 },
    { id: "valid", scope: "workspace", version: 1 },
    { id: "valid", scope: "host", version: 0 },
    { id: "valid", scope: "host", version: 1.5 },
    { id: "valid", scope: "host", version: Number.MAX_SAFE_INTEGER + 1 },
  ])("rejects invalid settings metadata %#", (input) => {
    expect(() => defineSettingsAtRuntime({ ...input, schema: z.object({}) })).toThrow();
  });

  it("builds namespaced read, write, and reset RPC contracts", () => {
    const rpc = settingsRpc("editor_preferences");

    expect(Object.keys(rpc)).toEqual(["read", "write", "reset"]);
    expect(rpc.read.name).toBe("settings.editor_preferences.read");
    expect(rpc.write.name).toBe("settings.editor_preferences.write");
    expect(rpc.reset.name).toBe("settings.editor_preferences.reset");
    expect(rpc.write.input.parse({ revision: "r1", values: { theme: "dark" } })).toEqual({
      revision: "r1",
      values: { theme: "dark" },
    });
    expect(() => rpc.reset.input.parse({ revision: 1 })).toThrow(z.ZodError);
  });
});

describe("plugin attachment contracts", () => {
  const search = defineRpc({
    name: "issues.search",
    input: z.object({ query: z.string() }),
    output: PluginAttachmentSearchPayloadSchema,
  });

  it("preserves a valid source definition and parses every standard item field", () => {
    const source = defineAttachmentSource({
      id: "issues",
      title: "Issue",
      icon: { svg: '<svg viewBox="0 0 1 1"></svg>' },
      pickerTitle: "Attach issue",
      searchPlaceholder: "Search issues",
      search,
    });
    const payload = PluginAttachmentSearchPayloadSchema.parse({
      items: [
        {
          id: "issue-1",
          identifier: "ENG-1",
          title: "Plugin testing",
          subtitle: "SDK",
          url: "https://example.com/issues/1",
          text: "Issue snapshot",
          resourceType: "issue",
        },
      ],
    });

    expect(source.search).toBe(search);
    expect(payload.items[0]).toMatchObject({ id: "issue-1", subtitle: "SDK" });
  });

  it("rejects invalid URLs and missing attachment fields", () => {
    expect(() =>
      PluginAttachmentItemSchema.parse({
        id: "issue-1",
        identifier: "ENG-1",
        title: "Plugin testing",
        url: "not a URL",
        text: "snapshot",
        resourceType: "issue",
      }),
    ).toThrow(z.ZodError);
    expect(() => PluginAttachmentSearchPayloadSchema.parse({ items: [{ id: "issue-1" }] })).toThrow(
      z.ZodError,
    );
  });
});
