import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openDaemonDatabase, type DaemonDatabase } from "../../database/index.js";
import { createTempDir } from "../../../test-utils/temp-dir.js";
import type { McpServerAuthKind } from "@getpaseo/protocol/messages";
import { CredentialStore } from "./credential-store.js";
import { mcpServerSchema } from "./schema.js";

const BOTH: ReadonlySet<McpServerAuthKind> = new Set(["token", "oauth"]);
const logger = pino({ level: "silent" });

describe("CredentialStore upstream lifecycle", () => {
  let nowMs: number;
  let databases: DaemonDatabase[];

  beforeEach(() => {
    nowMs = Date.parse("2026-12-29T00:00:00.000Z");
    databases = [];
  });

  afterEach(() => {
    for (const database of databases) database.close();
  });

  async function openStore(directory: string, now: () => Date = () => new Date(nowMs)) {
    const database = openDaemonDatabase({
      path: path.join(directory, "paseo.db"),
      modules: [mcpServerSchema],
      logger,
    });
    databases.push(database);
    return { database, store: new CredentialStore({ database, now, logger }) };
  }

  function issue(
    store: CredentialStore,
    authKind: McpServerAuthKind = "token",
    expiresAt: string | null = null,
  ) {
    return store.issue({
      label: authKind === "oauth" ? "Signed-in app" : "Owner token",
      authKind,
      permissions: ["daemon.read", "daemon.read", "workspace.read"],
      expiresAt,
      redirectHost: authKind === "oauth" ? "app.example" : null,
    });
  }

  test("reopens with the same metadata and authenticates an issued OAuth credential", async () => {
    const directory = await createTempDir("credential-store-upstream-ae70-persist-");
    const first = await openStore(directory);
    const expiresAt = new Date(nowMs + 60_000).toISOString();
    const issued = issue(first.store, "oauth", expiresAt);
    first.database.close();

    const reopened = await openStore(directory);
    expect(reopened.store.list()).toEqual([issued.credential]);
    expect(reopened.store.authenticate(issued.token, BOTH)).toMatchObject({
      id: issued.credential.id,
      label: "Signed-in app",
      authKind: "oauth",
      redirectHost: "app.example",
      permissions: ["daemon.read", "workspace.read"],
      expiresAt,
    });
  });

  test("isolates credentials between separate daemon databases", async () => {
    const firstDirectory = await createTempDir("credential-store-upstream-ae70-first-");
    const secondDirectory = await createTempDir("credential-store-upstream-ae70-second-");
    const first = await openStore(firstDirectory);
    const second = await openStore(secondDirectory);
    const firstIssued = issue(first.store);
    const secondIssued = issue(second.store);

    expect(first.store.authenticate(firstIssued.token, BOTH)?.id).toBe(firstIssued.credential.id);
    expect(first.store.authenticate(secondIssued.token, BOTH)).toBeNull();
    expect(second.store.authenticate(secondIssued.token, BOTH)?.id).toBe(
      secondIssued.credential.id,
    );
    expect(second.store.authenticate(firstIssued.token, BOTH)).toBeNull();
  });

  test("persists revocation across a restart and removes the credential", async () => {
    const directory = await createTempDir("credential-store-upstream-ae70-revoke-");
    const first = await openStore(directory);
    const issued = issue(first.store);
    first.database.close();

    const reopened = await openStore(directory);
    let notifications = 0;
    reopened.store.subscribe(() => {
      notifications += 1;
    });
    expect(reopened.store.revoke(issued.credential.id)).toBe(true);
    expect(reopened.store.revoke(issued.credential.id)).toBe(false);
    expect(notifications).toBe(1);
    expect(reopened.store.authenticate(issued.token, BOTH)).toBeNull();
    expect(reopened.store.list()).toEqual([]);

    reopened.database.close();
    const afterRevoke = await openStore(directory);
    expect(afterRevoke.store.list()).toEqual([]);
    expect(afterRevoke.store.authenticate(issued.token, BOTH)).toBeNull();
  });

  test("rejects an expired credential after reopening and allows explicit cleanup", async () => {
    const directory = await createTempDir("credential-store-upstream-ae70-expiry-");
    const first = await openStore(directory);
    const issued = issue(first.store, "token", new Date(nowMs + 1_000).toISOString());
    first.database.close();

    nowMs += 1_000;
    const reopened = await openStore(directory);
    expect(reopened.store.authenticate(issued.token, BOTH)).toBeNull();
    expect(reopened.store.list()).toEqual([issued.credential]);

    expect(reopened.store.revoke(issued.credential.id)).toBe(true);
    expect(reopened.store.list()).toEqual([]);
  });
});
