import { expect, test } from "vitest";

import { createToolHosts, withHostClientName, type ToolHosts } from "./index.js";

test("host tool routes carry the calling clientName", async () => {
  const seen: Array<string | undefined> = [];
  const hosts = {
    openRoute: async (input: { clientName?: string }) => {
      seen.push(input.clientName);
      throw Object.assign(new Error("Only the same user can control this local host"), {
        code: "permission_denied",
      });
    },
  } as never;

  await expect(
    createToolHosts(hosts).use("srv_local", async () => "ok", "Alice"),
  ).rejects.toThrow();
  expect(seen).toEqual(["Alice"]);
});

test("withHostClientName binds the caller name to remote tool routes", async () => {
  const seen: Array<string | undefined> = [];
  const hosts: ToolHosts = {
    directory: async () => ({ self: { serverId: "origin", label: "Origin" }, hosts: [] }),
    use: async (_serverId, action, clientName) => {
      seen.push(clientName);
      return action({} as never);
    },
  };

  await expect(
    withHostClientName(hosts, "Alice").use("srv_remote", async () => "ok"),
  ).resolves.toBe("ok");
  expect(seen).toEqual(["Alice"]);
});
