import { expect, test } from "vitest";
import type { HostDirectory, HostSummary } from "@getpaseo/protocol/hosts";

import {
  createToolHosts,
  resolveHostDestination,
  withHostClientName,
  type ToolHosts,
} from "./index.js";

function hostEntry(input: {
  registrationId: string;
  serverId: string | null;
  label: string;
  remark?: string | null;
  sourceKey?: string;
}): HostSummary {
  const sourceKey = input.sourceKey ?? input.registrationId;
  return {
    registrationId: input.registrationId,
    serverId: input.serverId,
    label: input.label,
    source: { id: `client:${sourceKey}`, key: sourceKey },
    metadata: { autoRegistered: "local" },
    enabled: true,
    status: input.serverId ? "online" : "offline",
    targetDescription: `relay://relay.example/${input.registrationId}`,
    lastOnlineAt: null,
    nextRetryAt: null,
    error: null,
    remark: input.remark ?? null,
  };
}

function directory(hosts: HostSummary[]): HostDirectory {
  return { self: { serverId: "srv_origin", label: "Origin" }, hosts };
}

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

test("resolves device destinations by serverId, name, or remark", () => {
  const hosts = directory([
    hostEntry({
      registrationId: "hst_office",
      serverId: "srv_office",
      label: "Office Mac",
      remark: "Design Mac",
    }),
    hostEntry({ registrationId: "hst_build", serverId: "srv_build", label: "Build PC" }),
  ]);

  expect(
    resolveHostDestination({
      directory: hosts,
      requested: "srv_office",
      localServerId: "srv_origin",
    }),
  ).toBe("srv_office");
  expect(
    resolveHostDestination({
      directory: hosts,
      requested: " office mac ",
      localServerId: "srv_origin",
    }),
  ).toBe("srv_office");
  expect(
    resolveHostDestination({
      directory: hosts,
      requested: "DESIGN MAC",
      localServerId: "srv_origin",
    }),
  ).toBe("srv_office");
  expect(
    resolveHostDestination({ directory: hosts, requested: "Origin", localServerId: "srv_origin" }),
  ).toBe("srv_origin");
  expect(resolveHostDestination({ directory: hosts, localServerId: "srv_origin" })).toBe(
    "srv_origin",
  );
  expect(
    resolveHostDestination({
      directory: hosts,
      requested: "srv_missing",
      localServerId: "srv_origin",
    }),
  ).toBe("srv_missing");
});

test("deduplicates repeated registrations of the same local device", () => {
  const hosts = directory([
    hostEntry({
      registrationId: "hst_primary",
      serverId: "srv_office",
      label: "Office Mac",
      remark: "Design Mac",
      sourceKey: "srv_office",
    }),
    hostEntry({
      registrationId: "hst_secondary",
      serverId: null,
      label: "Office Mac",
      remark: "Design Mac",
      sourceKey: "srv_office",
    }),
  ]);

  expect(
    resolveHostDestination({
      directory: hosts,
      requested: "Design Mac",
      localServerId: "srv_origin",
    }),
  ).toBe("srv_office");
});

test("rejects ambiguous device names and remarks", () => {
  const hosts = directory([
    hostEntry({ registrationId: "hst_office", serverId: "srv_office", label: "Office Mac" }),
    hostEntry({ registrationId: "hst_lab", serverId: "srv_lab", label: "Office Mac" }),
  ]);

  expect(() =>
    resolveHostDestination({
      directory: hosts,
      requested: "Office Mac",
      localServerId: "srv_origin",
    }),
  ).toThrow(/srv_office.*srv_lab/);
});

test("reports matching devices that have no routable serverId", () => {
  const hosts = directory([
    hostEntry({ registrationId: "hst_offline", serverId: null, label: "Offline Mac" }),
  ]);

  expect(() =>
    resolveHostDestination({
      directory: hosts,
      requested: "Offline Mac",
      localServerId: "srv_origin",
    }),
  ).toThrow(/offline/i);
});
