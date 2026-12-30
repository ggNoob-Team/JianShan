import { chmodSync, writeFileSync } from "node:fs";
import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import path from "node:path";
import { afterEach, expect, test } from "vitest";

import {
  buildBinaryDiagnosticRows,
  formatConfiguredCommand,
  formatDiagnosticStatus,
  formatProviderDiagnostic,
  resolveBinaryVersion,
  toDiagnosticErrorMessage,
} from "./diagnostic-utils.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) removeTempDirSync(root);
});

test("diagnostic formatting preserves structured process failures and truncates output", () => {
  const error = Object.assign(new Error("launch failed"), {
    code: 127,
    signal: "SIGTERM",
    stderr: "  stderr details  ",
    stdout: "stdout details",
    cause: new Error("missing binary"),
  });

  expect(toDiagnosticErrorMessage(error)).toBe(
    "launch failed\nexit code: 127\nsignal: SIGTERM\nstderr: stderr details\nstdout: stdout details\ncaused by: missing binary",
  );
  expect(toDiagnosticErrorMessage({ reason: "fixture" })).toBe('{"reason":"fixture"}');
  expect(formatDiagnosticStatus(false, { source: "probe", cause: error })).toContain(
    "Error (probe failed: launch failed",
  );
  expect(formatProviderDiagnostic("Pi", [{ label: "Status", value: "Unavailable" }])).toBe(
    "Pi\n  Status: Unavailable",
  );
});

test("diagnostic version and configured-command rows report local success and failure without external services", async () => {
  const root = createTempDirSync("paseo-pi-diagnostic-lane-y-", { cleanup: "manual" });
  roots.push(root);
  const good = path.join(root, "pi-good");
  const bad = path.join(root, "pi-bad");
  writeFileSync(good, "#!/bin/sh\nprintf 'Pi fixture 1.2.3\\n'\n");
  writeFileSync(bad, "#!/bin/sh\nprintf 'broken\\n' >&2\nexit 7\n");
  chmodSync(good, 0o755);
  chmodSync(bad, 0o755);

  expect(await resolveBinaryVersion(good)).toBe("Pi fixture 1.2.3");
  expect(await resolveBinaryVersion(bad)).toContain("error:");
  expect(
    formatConfiguredCommand(["pi", "--session"], {
      command: { mode: "append", args: ["--verbose"] },
    }),
  ).toBe("pi --verbose --session");
  expect(formatConfiguredCommand(["pi"], { command: { mode: "replace", argv: [good] } })).toBe(
    good,
  );

  const rows = await buildBinaryDiagnosticRows(
    { command: good, args: [], source: "override" },
    { available: true, resolvedPath: good },
    { binaryLabel: "Pi fixture", versionCommand: { command: good, args: ["--version"] } },
  );
  expect(rows).toEqual([
    { label: "Pi fixture", value: good },
    { label: "Resolved path", value: good },
    { label: "Version", value: "Pi fixture 1.2.3" },
  ]);
});
