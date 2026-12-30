import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  addModelVisibleStructuredContent,
  serializePaseoToolInputParameters,
} from "./paseo-tool-serialization.js";
import type { PaseoToolDefinition, PaseoToolResult } from "./types.js";

describe("Paseo tool serialization boundaries", () => {
  test("adds a compact model-readable summary before structured arrays", () => {
    const result: PaseoToolResult = {
      content: [],
      structuredContent: {
        agents: [
          { id: "agent-a", status: "running" },
          { id: "agent-b", status: "idle" },
        ],
        permissions: [{ id: "permission-1" }],
        note: "Keep this detail",
      },
    };

    expect(addModelVisibleStructuredContent(result)).toEqual({
      content: [
        {
          type: "text",
          text:
            "agents_count=2\npermissions_count=1\n\n" + JSON.stringify(result.structuredContent),
        },
      ],
      structuredContent: result.structuredContent,
    });
  });

  test("does not overwrite existing content or fabricate content for primitive structured values", () => {
    const existing: PaseoToolResult = {
      content: [{ type: "text", text: "already visible" }],
      structuredContent: { items: [{ id: "item-1" }] },
    };
    expect(addModelVisibleStructuredContent(existing)).toBe(existing);

    const primitive: PaseoToolResult = { content: [], structuredContent: ["one", "two"] };
    expect(addModelVisibleStructuredContent(primitive)).toEqual({
      content: [{ type: "text", text: '["one","two"]' }],
      structuredContent: ["one", "two"],
    });
  });

  test("serializes strict zod object schemas with defaults and descriptions", () => {
    const tool: PaseoToolDefinition = {
      name: "inspect",
      description: "Inspect a value",
      inputSchema: z.object({
        id: z.string().min(1).describe("The record id"),
        verbose: z.boolean().default(false),
      }),
      group: "orchestration",
      scope: "both",
      permission: "daemon.read",
      handler: async () => ({ content: [] }),
    };

    expect(serializePaseoToolInputParameters(tool)).toMatchObject({
      type: "object",
      properties: {
        id: { type: "string", minLength: 1, description: "The record id" },
        verbose: { type: "boolean", default: false },
      },
      required: ["id"],
    });
  });
});
