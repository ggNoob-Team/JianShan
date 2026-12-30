import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const logFile = vi.hoisted(() => ({ path: "" }));
vi.mock("electron-log/main", () => ({
  default: { transports: { file: { getFile: () => logFile } } },
}));

import { getDesktopAppLogs } from "./app-logs.js";

let directory = "";

afterEach(() => {
  if (directory) {
    rmSync(directory, { recursive: true, force: true });
    directory = "";
  }
});

describe("desktop app diagnostics logs", () => {
  it("returns the logger path and the last hundred non-empty lines", () => {
    directory = mkdtempSync(path.join(tmpdir(), "paseo-app-logs-"));
    logFile.path = path.join(directory, "paseo.log");
    writeFileSync(
      logFile.path,
      `${Array.from({ length: 105 }, (_, index) => `line-${index}`).join("\n")}\n`,
    );

    expect(getDesktopAppLogs()).toEqual({
      logPath: logFile.path,
      contents: Array.from({ length: 100 }, (_, index) => `line-${index + 5}`).join("\n"),
    });
  });
});
