import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clampWindowStateToWorkAreas,
  coerceWindowState,
  createWindowStateStore,
  type WindowState,
} from "./window-state.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "paseo-window-state-lane-i-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("window state lane I behavior", () => {
  it("rounds dimensions, enforces minimums, and requires both coordinates", () => {
    expect(
      coerceWindowState({ x: 10.4, y: "unknown", width: 399.4, height: 299.4, isMaximized: 1 }),
    ).toEqual({ width: 400, height: 300, isMaximized: false });
    expect(
      coerceWindowState({ x: 10.4, y: 20.6, width: 800.4, height: 600.4, isMaximized: true }),
    ).toEqual({ x: 10, y: 21, width: 800, height: 600, isMaximized: true });
  });

  it("selects the display with enough visible overlap and clamps the saved position", () => {
    const state: WindowState = {
      x: 1800,
      y: 900,
      width: 2400,
      height: 1500,
      isMaximized: false,
    };

    expect(
      clampWindowStateToWorkAreas(state, [
        { x: 0, y: 0, width: 1920, height: 1080 },
        { x: 1920, y: 0, width: 1280, height: 1024 },
      ]),
    ).toEqual({
      x: 1920,
      y: 0,
      width: 1280,
      height: 1024,
      isMaximized: false,
    });
  });

  it("does not let a synchronous close-time save get overwritten by a queued async save", async () => {
    const directory = await temporaryDirectory();
    const store = createWindowStateStore({ userDataPath: directory });
    const oldState: WindowState = {
      x: 10,
      y: 20,
      width: 800,
      height: 600,
      isMaximized: false,
    };
    const finalState: WindowState = {
      x: 30,
      y: 40,
      width: 1000,
      height: 700,
      isMaximized: true,
    };

    const pendingSave = store.save(oldState);
    store.saveSync(finalState);
    await pendingSave;

    const persisted = JSON.parse(await readFile(path.join(directory, "window-state.json"), "utf8"));
    expect(persisted.state).toEqual(finalState);
  });
});
