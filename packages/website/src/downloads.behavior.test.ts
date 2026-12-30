import { describe, expect, it } from "vitest";
import {
  AppleIcon,
  downloadUrls,
  getDesktopDownload,
  LinuxIcon,
  releaseBase,
  thanksPageHref,
  WindowsIcon,
} from "./downloads";

const release = {
  version: "0.14.8",
  linuxAppImageAsset: "Paseo-0.14.8-x86_64.AppImage",
  windowsX64Asset: "Paseo-Setup-0.14.8-x64.exe",
  windowsArm64Asset: null,
};

describe("download links", () => {
  it("builds every release asset URL from the release metadata", () => {
    expect(downloadUrls(release)).toEqual({
      macAppleSilicon:
        "https://github.com/getpaseo/paseo/releases/download/v0.14.8/Paseo-0.14.8-arm64.dmg",
      macIntel: "https://github.com/getpaseo/paseo/releases/download/v0.14.8/Paseo-0.14.8-x64.dmg",
      linuxAppImage:
        "https://github.com/getpaseo/paseo/releases/download/v0.14.8/Paseo-0.14.8-x86_64.AppImage",
      linuxDeb:
        "https://github.com/getpaseo/paseo/releases/download/v0.14.8/Paseo-0.14.8-amd64.deb",
      linuxRpm:
        "https://github.com/getpaseo/paseo/releases/download/v0.14.8/Paseo-0.14.8-x86_64.rpm",
      windowsExeX64:
        "https://github.com/getpaseo/paseo/releases/download/v0.14.8/Paseo-Setup-0.14.8-x64.exe",
      windowsExeArm64: null,
      androidApk:
        "https://github.com/getpaseo/paseo/releases/download/v0.14.8/paseo-v0.14.8-android.apk",
    });
    expect(releaseBase(release.version)).toBe(
      "https://github.com/getpaseo/paseo/releases/download/v0.14.8",
    );
  });

  it("encodes the release file and localizes the thanks page", () => {
    const file = "https://github.com/getpaseo/paseo/releases/download/v0.14.8/Paseo arm64.dmg";
    const href = thanksPageHref(file, "zh-CN");
    const url = new URL(href, "https://paseo.sh");

    expect(url.pathname).toBe("/zh-CN/download/thanks");
    expect(url.searchParams.get("file")).toBe(file);
  });

  it("chooses the platform-specific primary desktop download", () => {
    expect(getDesktopDownload(release, "mac", "en")).toMatchObject({
      label: "Mac",
      href: "/download/thanks?file=https%3A%2F%2Fgithub.com%2Fgetpaseo%2Fpaseo%2Freleases%2Fdownload%2Fv0.14.8%2FPaseo-0.14.8-arm64.dmg",
      icon: AppleIcon,
    });
    expect(getDesktopDownload(release, "windows", "en")).toMatchObject({
      label: "Windows",
      icon: WindowsIcon,
    });
    expect(getDesktopDownload(release, "linux", "en")).toMatchObject({
      label: "Linux",
      icon: LinuxIcon,
    });
  });
});
