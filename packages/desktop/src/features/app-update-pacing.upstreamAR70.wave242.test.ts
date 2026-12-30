import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AUTOMATIC_CHECK_INTERVAL_MS,
  UPDATE_COOLDOWN_MS,
  createAppUpdatePacing,
} from "./app-update-pacing.js";
import { isNewerVersion, isNextPatchRelease } from "./app-update-version.js";

const START = Date.parse("2026-12-30T12:00:00.000Z");
const temporaryDirectories: string[] = [];

async function createStatePath(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "paseo-update-pacing-wave242-"));
  temporaryDirectories.push(directory);
  return path.join(directory, "app-update-pacing.json");
}

function createPacing(
  filePath: string,
  currentVersion: () => string,
  now: () => number,
  errors: unknown[],
) {
  return createAppUpdatePacing({
    filePath: () => filePath,
    currentVersion,
    now,
    reportError: (error) => errors.push(error),
  });
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("app update version ordering upstream boundaries", () => {
  it.each([
    ["v2.4.1", "2.4.0", true],
    ["2.4.0+build.9", "2.4.0", false],
    ["2.4.0", "2.4.0-rc.9", true],
    ["2.4.0-beta.10", "2.4.0-beta.9", true],
    ["2.4.0-beta.2.1", "2.4.0-beta.2", true],
    ["2.4", "2.3.9", false],
    ["nightly", "2.4.0", false],
  ])("orders %s against %s as %s", (candidate, baseline, expected) => {
    expect(isNewerVersion(candidate, baseline)).toBe(expected);
  });

  it.each([
    ["2.4.0", "2.4.1", true],
    ["2.4.0", "2.4.2", false],
    ["2.4.0", "2.5.0", false],
    ["2.4.0-rc.1", "2.4.1", false],
    ["2.4.0", "v2.4.1", true],
  ])("recognizes the direct patch successor %s -> %s as %s", (previous, next, expected) => {
    expect(isNextPatchRelease(previous, next)).toBe(expected);
  });
});

describe("app update pacing retry and virtual clock behavior", () => {
  it("fails open on damaged state, then recovers into normal six-hour throttling", async () => {
    const filePath = await createStatePath();
    await writeFile(filePath, "{ damaged state", "utf8");
    let now = START;
    const errors: unknown[] = [];
    const pacing = createPacing(
      filePath,
      () => "2.4.0",
      () => now,
      errors,
    );

    await expect(pacing.isAutomaticCheckDue()).resolves.toBe(true);
    expect(errors).toHaveLength(1);

    await expect(pacing.recordAutomaticCheck()).resolves.toBeUndefined();
    await expect(pacing.isAutomaticCheckDue()).resolves.toBe(false);
    now += AUTOMATIC_CHECK_INTERVAL_MS;
    await expect(pacing.isAutomaticCheckDue()).resolves.toBe(true);
  });

  it("serializes check recording and keeps the retry window open after a clock rollback", async () => {
    const filePath = await createStatePath();
    let now = START;
    const errors: unknown[] = [];
    const pacing = createPacing(
      filePath,
      () => "2.4.0",
      () => now,
      errors,
    );

    await Promise.all([pacing.recordAutomaticCheck(), pacing.recordAutomaticCheck()]);
    now -= AUTOMATIC_CHECK_INTERVAL_MS + 1;
    await expect(pacing.isAutomaticCheckDue()).resolves.toBe(true);
    expect(errors).toEqual([]);

    const persisted = JSON.parse(await readFile(filePath, "utf8")) as {
      lastAutoCheckAt: number;
      lastVersionSeen: string;
      lastAutoUpdateAt: number | null;
    };
    expect(persisted).toEqual({
      lastAutoCheckAt: START,
      lastVersionSeen: "2.4.0",
      lastAutoUpdateAt: null,
    });
  });

  it("starts and expires the update cooldown when a newer build launches", async () => {
    const filePath = await createStatePath();
    let now = START;
    const errors: unknown[] = [];
    await createPacing(
      filePath,
      () => "2.4.0",
      () => now,
      errors,
    ).start();

    const upgraded = createPacing(
      filePath,
      () => "2.4.1",
      () => now,
      errors,
    );
    await expect(upgraded.isInUpdateCooldown()).resolves.toBe(true);
    now += UPDATE_COOLDOWN_MS - 1;
    await expect(upgraded.isInUpdateCooldown()).resolves.toBe(true);
    now += 1;
    await expect(upgraded.isInUpdateCooldown()).resolves.toBe(false);
    expect(errors).toEqual([]);
  });
});
