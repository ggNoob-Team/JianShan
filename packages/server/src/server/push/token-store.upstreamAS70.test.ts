import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  normalizeNotificationPreferences,
  type NotificationPreferencesInput,
} from "@getpaseo/protocol/notification-preferences";

import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { PushTokenStore } from "./token-store.js";

const LEASE_MS = 48 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-29T00:00:00.000Z");
const LEGACY_EXPIRES_AT = "2026-12-30T00:00:00.000Z";
const homes: string[] = [];

function createTokenPath(): string {
  const home = createTempDirSync("paseo-push-token-upstream-as-", { cleanup: "manual" });
  homes.push(home);
  return join(home, "push-tokens.json");
}

afterEach(() => {
  for (const home of homes.splice(0).toReversed()) removeTempDirSync(home);
});

describe("PushTokenStore upstream persistence", () => {
  test("merges legacy device registrations into subscriptions without duplicating tokens", () => {
    const filePath = createTokenPath();
    const tokenA = "ExponentPushToken[synthetic-phone-a]";
    const tokenB = "ExponentPushToken[synthetic-phone-b]";
    const tokenC = "ExponentPushToken[synthetic-phone-c]";
    writeFileSync(
      filePath,
      JSON.stringify({
        subscriptions: [
          {
            token: ` ${tokenA} `,
            expiresAt: "2026-12-31T00:00:00.000Z",
            preferences: {
              events: { agentFinished: true },
              plugins: { muted: ["quiet-plugin", "alpha-plugin", "quiet-plugin"] },
            },
          },
          { token: tokenB, expiresAt: LEGACY_EXPIRES_AT },
        ],
        tokens: [tokenA, ` ${tokenC} `, 42],
      }),
    );

    const store = new PushTokenStore(createTestLogger(), filePath, () => NOW, LEASE_MS);
    const preferences = normalizeNotificationPreferences({
      events: { agentFinished: true },
      plugins: { muted: ["quiet-plugin", "alpha-plugin", "quiet-plugin"] },
    });

    expect(store.getActiveSubscriptions()).toEqual([
      { token: tokenA, expiresAt: NOW + LEASE_MS, preferences },
      { token: tokenB, expiresAt: Date.parse(LEGACY_EXPIRES_AT) },
      { token: tokenC, expiresAt: NOW + LEASE_MS },
    ]);
    expect(JSON.parse(readFileSync(filePath, "utf8"))).toEqual({
      subscriptions: [
        { token: tokenA, expiresAt: new Date(NOW + LEASE_MS).toISOString(), preferences },
        { token: tokenB, expiresAt: LEGACY_EXPIRES_AT },
        { token: tokenC, expiresAt: new Date(NOW + LEASE_MS).toISOString() },
      ],
    });
  });

  test("coalesces repeated registration of one device and preserves preferences on heartbeat renewal", () => {
    const filePath = createTokenPath();
    const writes: Array<string | NodeJS.ArrayBufferView> = [];
    const preferences: NotificationPreferencesInput = {
      enabled: true,
      events: { agentFinished: true },
      plugins: { muted: ["muted-plugin"] },
    };
    const store = new PushTokenStore(
      createTestLogger(),
      filePath,
      () => NOW,
      LEASE_MS,
      (target, payload) => {
        writes.push(payload);
        writeFileSync(target, payload);
      },
    );

    store.renewToken(" ExponentPushToken[synthetic-phone] ", preferences);
    store.renewToken("ExponentPushToken[synthetic-phone]", preferences);
    store.renewToken(" ExponentPushToken[synthetic-phone] ");

    expect(writes).toHaveLength(1);
    expect(store.getActiveSubscriptions()).toEqual([
      {
        token: "ExponentPushToken[synthetic-phone]",
        expiresAt: NOW + LEASE_MS,
        preferences: normalizeNotificationPreferences(preferences),
      },
    ]);
    expect(JSON.parse(readFileSync(filePath, "utf8")).subscriptions).toHaveLength(1);
  });

  test("reopens and removes a device, then keeps state intact across a failed registration and retry", () => {
    const filePath = createTokenPath();
    const tokenA = "ExponentPushToken[synthetic-phone-a]";
    const tokenB = "ExponentPushToken[synthetic-phone-b]";
    const tokenC = "ExponentPushToken[synthetic-phone-c]";
    const first = new PushTokenStore(createTestLogger(), filePath, () => NOW, LEASE_MS);
    first.renewToken(tokenA);
    first.renewToken(tokenB);

    const reopened = new PushTokenStore(createTestLogger(), filePath, () => NOW, LEASE_MS);
    reopened.revokeToken(` ${tokenA} `);
    expect(reopened.getActiveTokens()).toEqual([tokenB]);
    expect(JSON.parse(readFileSync(filePath, "utf8"))).toEqual({
      subscriptions: [{ token: tokenB, expiresAt: new Date(NOW + LEASE_MS).toISOString() }],
    });

    const persistedBeforeFailure = readFileSync(filePath, "utf8");
    let failWrites = true;
    const recovering = new PushTokenStore(
      createTestLogger(),
      filePath,
      () => NOW,
      LEASE_MS,
      (target, payload) => {
        if (failWrites) throw new Error("synthetic disk full");
        writeFileSync(target, payload);
      },
    );

    expect(() => recovering.renewToken(tokenC)).toThrow("synthetic disk full");
    expect(recovering.getActiveTokens()).toEqual([tokenB]);
    expect(readFileSync(filePath, "utf8")).toBe(persistedBeforeFailure);

    failWrites = false;
    recovering.renewToken(tokenC);
    expect(recovering.getActiveTokens()).toEqual([tokenB, tokenC]);
    expect(JSON.parse(readFileSync(filePath, "utf8"))).toEqual({
      subscriptions: [
        { token: tokenB, expiresAt: new Date(NOW + LEASE_MS).toISOString() },
        { token: tokenC, expiresAt: new Date(NOW + LEASE_MS).toISOString() },
      ],
    });
  });
});
