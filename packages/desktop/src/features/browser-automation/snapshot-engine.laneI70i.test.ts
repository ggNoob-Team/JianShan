import { describe, expect, it } from "vitest";
import { BrowserSnapshotEngine, type SnapshotPage } from "./snapshot-engine.js";

class LaneSnapshotPage implements SnapshotPage {
  public snapshotValue: unknown = { malformed: true };
  public actionResult: unknown = { ok: true };
  public readonly scripts: string[] = [];
  public getURL(): string {
    return "https://example.test";
  }
  public async executeJavaScript(code: string): Promise<unknown> {
    this.scripts.push(code);
    if (code.includes("__PASEO_ARIA_SNAPSHOT__")) return this.snapshotValue;
    return this.actionResult;
  }
}

function validSnapshot() {
  return {
    marker: "__PASEO_ARIA_SNAPSHOT__",
    root: {
      kind: "role",
      role: "document",
      name: "Fixture",
      tagName: "document",
      children: [
        {
          kind: "role",
          role: "textbox",
          name: "Name",
          tagName: "input",
          ref: "@e1",
          fingerprint: {
            role: "textbox",
            name: "Name",
            tagName: "input",
            type: "text",
            ariaLabel: "",
          },
          children: [],
        },
      ],
    },
    refs: [
      {
        ref: "@e1",
        fingerprint: {
          role: "textbox",
          name: "Name",
          tagName: "input",
          type: "text",
          ariaLabel: "",
        },
      },
    ],
    truncated: false,
    stats: { nodeCount: 2, refCount: 1, textLength: 0 },
  };
}

describe("browser snapshot engine lane I-i behavior", () => {
  it("falls back to an empty document for malformed host snapshots", async () => {
    const page = new LaneSnapshotPage();
    const engine = new BrowserSnapshotEngine();

    await expect(engine.snapshot({ browserId: "browser-i", page })).resolves.toEqual({
      format: "aria-yaml",
      snapshot: "- document",
      truncated: false,
      stats: { nodeCount: 0, refCount: 0, textLength: 10, iframeCount: 0, maxDepth: 0 },
    });
  });

  it("returns stale and missing ref outcomes without executing page action scripts", async () => {
    const page = new LaneSnapshotPage();
    page.snapshotValue = validSnapshot();
    const engine = new BrowserSnapshotEngine();
    await engine.snapshot({ browserId: "browser-i", page });
    page.scripts.length = 0;

    await expect(
      engine.fill({ browserId: "browser-i", page, ref: "@missing", value: "x" }),
    ).resolves.toEqual({ ok: false, reason: "missing_ref" });
    engine.clearBrowser("browser-i");
    await expect(
      engine.select({ browserId: "browser-i", page, ref: "@e1", value: "x" }),
    ).resolves.toEqual({ ok: false, reason: "stale_ref" });
    expect(page.scripts).toEqual([]);
  });

  it("turns a page-level false action result into a stale reference", async () => {
    const page = new LaneSnapshotPage();
    page.snapshotValue = validSnapshot();
    page.actionResult = false;
    const engine = new BrowserSnapshotEngine();
    await engine.snapshot({ browserId: "browser-i", page });

    await expect(
      engine.select({ browserId: "browser-i", page, ref: "@e1", value: "Ada" }),
    ).resolves.toEqual({ ok: false, reason: "stale_ref" });
    expect(page.scripts).toHaveLength(2);
  });
});
