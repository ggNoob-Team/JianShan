import { describe, expect, it } from "vitest";

import { waitForActionableTarget } from "./actionability.js";

class PageAdapter {
  readonly scripts: string[] = [];

  constructor(private readonly result: unknown) {}

  getURL(): string {
    return "https://example.test";
  }

  async executeJavaScript(code: string): Promise<unknown> {
    this.scripts.push(code);
    return this.result;
  }
}

describe("browser actionability boundary", () => {
  it("returns a validated point and rectangle from the guest page", async () => {
    const page = new PageAdapter({
      ok: true,
      target: { point: { x: 21.5, y: 42 }, rect: { x: 10, y: 20, width: 23, height: 44 } },
    });

    await expect(
      waitForActionableTarget({
        page,
        elementExpression: "document.activeElement",
        editable: true,
      }),
    ).resolves.toEqual({
      ok: true,
      target: { point: { x: 21.5, y: 42 }, rect: { x: 10, y: 20, width: 23, height: 44 } },
    });
    expect(page.scripts).toHaveLength(1);
  });

  it("normalizes malformed guest results to a timeout", async () => {
    const page = new PageAdapter({
      ok: true,
      target: { point: { x: Number.NaN, y: 2 }, rect: { x: 0, y: 0, width: 1, height: 1 } },
    });

    await expect(waitForActionableTarget({ page, elementExpression: "null" })).resolves.toEqual({
      ok: false,
      reason: "timeout",
    });
  });

  it("preserves a stale reference result and its recovery detail", async () => {
    const page = new PageAdapter({ ok: false, reason: "stale_ref", detail: "ref disappeared" });

    await expect(waitForActionableTarget({ page, elementExpression: "null" })).resolves.toEqual({
      ok: false,
      reason: "stale_ref",
      detail: "ref disappeared",
    });
  });
});
