import assert from "node:assert/strict";
import test from "node:test";
import {
  parseChangelogBody,
  parseChangelogEntries,
  stripChangelogMarkup,
} from "./changelog-utils.mjs";

test("parses release headings and keeps each entry's body bounded by the next release", () => {
  const entries = parseChangelogEntries(
    [
      "# Changelog",
      "",
      "## [0.2.0] - 2026-05-02",
      "",
      "- New dashboard",
      "",
      "## 0.1.0 - 2026-05-01",
      "",
      "- Initial release",
    ].join("\n"),
  );

  assert.deepEqual(entries, [
    {
      version: "0.2.0",
      date: "2026-05-02",
      headingLineIndex: 2,
      bodyLines: ["- New dashboard"],
    },
    {
      version: "0.1.0",
      date: "2026-05-01",
      headingLineIndex: 6,
      bodyLines: ["- Initial release"],
    },
  ]);
});

test("renders notes and sections as clean store-ready text", () => {
  const parsed = parseChangelogBody([
    "> **Important:** reinstall after upgrading ([details](https://example.test))",
    ">",
    "> The old process cannot update itself.",
    "",
    "### Improvements",
    "- Added **mobile** controls (by @paseo)",
    "- `paseo run` accepts [worktrees](https://example.test/worktrees)",
  ]);

  assert.deepEqual(parsed, {
    notes: [
      "Important: reinstall after upgrading (details)\nThe old process cannot update itself.",
    ],
    sections: [
      {
        title: "Improvements",
        bullets: ["Added mobile controls", "paseo run accepts worktrees"],
      },
    ],
  });
});

test("strips markdown links and attribution suffixes without changing the message", () => {
  assert.equal(
    stripChangelogMarkup("Fix [the crash](https://example.test) (by @paseo)"),
    "Fix the crash",
  );
  assert.equal(
    stripChangelogMarkup("Keep `--json` and **bold** wording"),
    "Keep --json and bold wording",
  );
});
