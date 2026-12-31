import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { getTranslator } from "~/i18n";
import { HubLockup, PaseoHubLockup, PaseoHubMark, PaseoLockup, PaseoMark } from "./paseo-brand";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const WEBSITE_PUBLIC = path.join(REPO_ROOT, "packages/website/public");

function extractPathData(svg: string): string[] {
  return [...svg.matchAll(/\bd="([^"]+)"/g)].map((m) => m[1]);
}

const lakeIcon = readFileSync(
  path.join(REPO_ROOT, "packages/app/assets/images/QianDaoLake.icon/Assets/lake.svg"),
  "utf8",
);

describe("product branding", () => {
  it("uses the app island and wave mark on the website and in public assets", () => {
    const html = renderToStaticMarkup(<PaseoMark className="h-6 w-6" />);
    expect(html).toContain('fill="currentColor"');
    const layers = extractPathData(lakeIcon);
    expect(layers).toHaveLength(4);
    expect(extractPathData(html)).toEqual(layers);
    for (const svg of [
      readFileSync(path.join(REPO_ROOT, "assets/brand/qiandaolake.svg"), "utf8"),
      readFileSync(path.join(WEBSITE_PUBLIC, "logo.svg"), "utf8"),
      readFileSync(path.join(WEBSITE_PUBLIC, "favicon.svg"), "utf8"),
      readFileSync(path.join(REPO_ROOT, "docs/webview/assets/lake.svg"), "utf8"),
      readFileSync(path.join(REPO_ROOT, "packages/server/src/server/admin/ui/lake.svg"), "utf8"),
      readFileSync(
        path.join(REPO_ROOT, "packages/desktop/assets/icon.icon/Assets/lake.svg"),
        "utf8",
      ),
    ]) {
      expect(svg).toContain('viewBox="0 0 700 700"');
      // Standalone tiles also have a background path, unlike the transparent OS layers.
      expect(extractPathData(svg)).toEqual(expect.arrayContaining(layers));
    }
  });

  it.each([
    ["zh-CN", "千岛湖"],
    ["en", "QianDaoLake"],
  ] as const)("renders the %s product and Hub names", (locale, name) => {
    const t = getTranslator(locale);
    expect(renderToStaticMarkup(<PaseoLockup name={t("common.appName")} />)).toContain(
      `${name}</span>`,
    );
    expect(renderToStaticMarkup(<PaseoHubLockup name={t("hub.title")} />)).toContain(
      `${name} Hub</span>`,
    );
    expect(t("home.metaTitle")).toContain(name);
    expect(t("docs.products.core.name")).toBe(name);
  });

  it("uses the lake mark for the Hub symbol and compact header", () => {
    expect(extractPathData(renderToStaticMarkup(<PaseoHubMark />))).toEqual(
      extractPathData(lakeIcon),
    );
    expect(renderToStaticMarkup(<HubLockup />)).toContain("Hub</span>");
  });

  it("keeps the lake and its Q tail inside the adaptive launcher mask", async () => {
    const { default: sharp } = await import("sharp");
    const layer = async (name: string) =>
      sharp(path.join(REPO_ROOT, `packages/app/assets/images/android-icon-${name}.png`))
        .extractChannel("alpha")
        .raw()
        .toBuffer({ resolveWithObject: true });
    const {
      data,
      info: { width, height },
    } = await layer("foreground");
    expect(width).toBe(height);
    expect(data.equals((await layer("monochrome")).data)).toBe(true);
    let radius = 0;
    for (let i = 0; i < data.length; i++) {
      if (!data[i]) continue;
      const dx = (i % width) + 0.5 - width / 2;
      const dy = Math.floor(i / width) + 0.5 - height / 2;
      radius = Math.max(radius, Math.hypot(dx, dy));
    }
    expect(radius).toBeGreaterThan(width / 4);
    expect(radius).toBeLessThanOrEqual((width * 33) / 108);
  });

  it("ships a multi-size favicon.ico with 48, 32, and 16px entries", () => {
    const ico = readFileSync(path.join(WEBSITE_PUBLIC, "favicon.ico"));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    const count = ico.readUInt16LE(4);
    const sizes: number[] = [];
    for (let i = 0; i < count; i += 1) {
      sizes.push(ico[6 + i * 16] || 256);
    }
    expect(sizes).toEqual([48, 32, 16]);
  });
});
