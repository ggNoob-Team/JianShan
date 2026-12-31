import { z } from "zod";

// Reject unknown fields rather than silently dropping a requested mode or approval flag.
export function tool(server, { name, description, input = {}, readOnly }, run) {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.strictObject(input),
      annotations: { readOnlyHint: readOnly, destructiveHint: false },
    },
    async (args) => {
      const result = await run(args);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: result,
      };
    },
  );
}
