import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import { getOrCreateCliClientId } from "./client-id.js";
import { resolveCallerAgentId } from "./caller-agent.js";
import {
  buildDaemonConnectionCommandError,
  defaultConnectTimeout,
  resolveClientPaseoHome,
} from "./client.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("CLI client offline boundaries", () => {
  it("creates one private client id in an explicit temporary home and reuses it", async () => {
    const home = await mkdtemp(path.join(tmpdir(), "paseo-cli-client-id-"));
    temporaryDirectories.push(home);

    const first = await getOrCreateCliClientId(home);
    const second = await getOrCreateCliClientId(home);

    expect(first).toMatch(/^cid_[0-9a-f]{32}$/);
    expect(second).toBe(first);
    expect((await readFile(path.join(home, "cli-client-id"), "utf8")).trim()).toBe(first);
  });

  it("selects a long offer timeout while keeping direct endpoint timeout bounded", () => {
    expect(defaultConnectTimeout({ kind: "endpoint", host: "localhost:6767" })).toBe(15_000);
    expect(defaultConnectTimeout({ kind: "instance", home: "/tmp/daemon-home" })).toBe(15_000);
  });

  it("keeps remote client-home resolution isolated from the endpoint address", () => {
    expect(
      resolveClientPaseoHome(
        { kind: "endpoint", host: "remote.test:6767" },
        { PASEO_HOME: "/tmp/explicit-client-home" },
      ),
    ).toBe("/tmp/explicit-client-home");
    expect(resolveClientPaseoHome({ kind: "instance", home: "/tmp/daemon-home" }, {})).toBe(
      "/tmp/daemon-home",
    );
  });

  it("builds actionable authentication and local-start remedies without exposing secrets", () => {
    const auth = buildDaemonConnectionCommandError({
      target: { kind: "endpoint", host: "remote.test:6767" },
      error: new Error("Password required"),
    });
    expect(auth).toEqual({
      code: "AUTH_REQUIRED",
      message: "Cannot connect to daemon at remote.test:6767: Password required",
      details: "The daemon requires a password. Set PASEO_PASSWORD and retry.",
    });

    const local = buildDaemonConnectionCommandError({
      target: { kind: "instance", home: "/tmp/paseo-home" },
      error: new Error("connection refused"),
    });
    expect(local.details).toBe('Start with: paseo daemon start --home "/tmp/paseo-home"');
  });

  it("resolves only the matching caller and preserves transport failures", async () => {
    const matching = {
      fetchAgent: async ({ agentId }: { agentId: string }) => ({ agent: { id: agentId } }),
    };
    await expect(resolveCallerAgentId(matching, { PASEO_AGENT_ID: " parent-1 " })).resolves.toBe(
      "parent-1",
    );

    const different = {
      fetchAgent: async () => ({ agent: { id: "other-agent" } }),
    };
    await expect(resolveCallerAgentId(different, { PASEO_AGENT_ID: "parent-1" })).resolves.toBe(
      undefined,
    );

    const disconnected = {
      fetchAgent: async (): Promise<never> => {
        throw new DaemonConnectionError("lost", "DAEMON_CONNECTION_LOST");
      },
    };
    await expect(
      resolveCallerAgentId(disconnected, { PASEO_AGENT_ID: "parent-1" }),
    ).rejects.toBeInstanceOf(DaemonConnectionError);
  });

  it("does not call a daemon for blank caller identifiers", async () => {
    let calls = 0;
    const client = {
      fetchAgent: async () => {
        calls += 1;
        return { agent: { id: "unexpected" } };
      },
    };

    await expect(resolveCallerAgentId(client, { PASEO_AGENT_ID: "   " })).resolves.toBeUndefined();
    expect(calls).toBe(0);
  });
});
