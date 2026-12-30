import { callPluginRpc } from "@getpaseo/plugin/client/host";
import { describe, expect, it } from "vitest";
import { increment } from "../../../plugin-examples/local-plugin/server/increment.js";
import { incrementRpc } from "../../../plugin-examples/local-plugin/shared/increment.js";

describe("local-plugin example", () => {
  it("increments values and identifies the plugin subprocess as the handler", () => {
    expect(increment({ value: -2.5 })).toEqual({
      value: -1.5,
      handledBy: "plugin subprocess",
    });
  });

  it("round-trips the server handler through the SDK RPC contract", async () => {
    const calls: Array<{ method: string; input: unknown }> = [];

    await expect(
      callPluginRpc(
        incrementRpc,
        async (method, input) => {
          calls.push({ method, input });
          return increment(incrementRpc.input.parse(input));
        },
        { value: 41 },
      ),
    ).resolves.toEqual({ value: 42, handledBy: "plugin subprocess" });

    expect(calls).toEqual([{ method: "increment", input: { value: 41 } }]);
  });

  it("rejects invalid inputs at the SDK contract boundary", () => {
    expect(incrementRpc.input.safeParse({ value: "not a number" }).success).toBe(false);
  });
});
