import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AndroidIcon,
  AppleIcon,
  downloadUrls,
  getDesktopDownload,
  LinuxIcon,
  parseReleaseAssetUrl,
  PlayStoreIcon,
  thanksPageHref,
  WindowsIcon,
} from "~/downloads";

const release = {
  version: "1.2.3-beta.4",
  linuxAppImageAsset: "Paseo-1.2.3-beta.4-x86_64.AppImage",
  windowsX64Asset: "Paseo-Setup-1.2.3-beta.4-x64.exe",
  windowsArm64Asset: "Paseo-Setup-1.2.3-beta.4-arm64.exe",
};

describe("download release routes", () => {
  it("keeps every platform URL on the exact release and includes optional ARM64 assets", () => {
    const urls = downloadUrls(release);

    expect(urls).toEqual({
      macAppleSilicon:
        "https://github.com/getpaseo/paseo/releases/download/v1.2.3-beta.4/Paseo-1.2.3-beta.4-arm64.dmg",
      macIntel:
        "https://github.com/getpaseo/paseo/releases/download/v1.2.3-beta.4/Paseo-1.2.3-beta.4-x64.dmg",
      linuxAppImage:
        "https://github.com/getpaseo/paseo/releases/download/v1.2.3-beta.4/Paseo-1.2.3-beta.4-x86_64.AppImage",
      linuxDeb:
        "https://github.com/getpaseo/paseo/releases/download/v1.2.3-beta.4/Paseo-1.2.3-beta.4-amd64.deb",
      linuxRpm:
        "https://github.com/getpaseo/paseo/releases/download/v1.2.3-beta.4/Paseo-1.2.3-beta.4-x86_64.rpm",
      windowsExeX64:
        "https://github.com/getpaseo/paseo/releases/download/v1.2.3-beta.4/Paseo-Setup-1.2.3-beta.4-x64.exe",
      windowsExeArm64:
        "https://github.com/getpaseo/paseo/releases/download/v1.2.3-beta.4/Paseo-Setup-1.2.3-beta.4-arm64.exe",
      androidApk:
        "https://github.com/getpaseo/paseo/releases/download/v1.2.3-beta.4/paseo-v1.2.3-beta.4-android.apk",
    });
  });

  it("selects each desktop platform and localizes the thanks route", () => {
    expect(getDesktopDownload(release, "windows", "zh-CN")).toEqual({
      label: "Windows",
      href: thanksPageHref(downloadUrls(release).windowsExeX64, "zh-CN"),
      icon: WindowsIcon,
    });
    expect(getDesktopDownload(release, "linux", "zh-CN")).toEqual({
      label: "Linux",
      href: thanksPageHref(downloadUrls(release).linuxAppImage, "zh-CN"),
      icon: LinuxIcon,
    });
    expect(getDesktopDownload(release, "mac", "zh-CN")).toEqual({
      label: "Mac",
      href: thanksPageHref(downloadUrls(release).macAppleSilicon, "zh-CN"),
      icon: AppleIcon,
    });
    expect(
      new URL(
        thanksPageHref("https://github.com/getpaseo/paseo/releases/download/v1/file.dmg", "zh-CN"),
        "https://paseo.sh",
      ).searchParams.get("file"),
    ).toBe("https://github.com/getpaseo/paseo/releases/download/v1/file.dmg");
  });

  it("normalizes in-scope release paths and rejects offline or hostile input", () => {
    const accepted = "https://github.com/getpaseo/paseo/releases/download/v1.2.3/file.dmg";
    expect(parseReleaseAssetUrl(accepted)).toBe(accepted);
    expect(parseReleaseAssetUrl(`${accepted}?download=1#mirror`)).toBe(
      `${accepted}?download=1#mirror`,
    );
    expect(parseReleaseAssetUrl("/getpaseo/paseo/releases/download/v1/file.dmg")).toBeNull();
    expect(
      parseReleaseAssetUrl("https://github.com/getpaseo/paseo/releases/other/file.dmg"),
    ).toBeNull();
    expect(
      parseReleaseAssetUrl("https://github.com/getpaseo/paseo/releases/download/v1/../secret.txt"),
    ).toBe("https://github.com/getpaseo/paseo/releases/download/secret.txt");
    expect(
      parseReleaseAssetUrl(
        "https://github.com/getpaseo/paseo/releases/download/v1/%2e%2e/%2e%2e/secret.txt",
      ),
    ).toBeNull();
    expect(parseReleaseAssetUrl(42)).toBeNull();
  });

  it("renders the platform store icons as visible SVG content for SSR", () => {
    const html = renderToStaticMarkup(
      <>
        <AndroidIcon aria-label="Android" />
        <PlayStoreIcon aria-label="Google Play" />
      </>,
    );

    expect(html).toContain('aria-label="Android"');
    expect(html).toContain('aria-label="Google Play"');
    expect(html).toContain("<path");
  });
});
