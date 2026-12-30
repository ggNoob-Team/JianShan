import { describe, expect, it } from "vitest";
import {
  getLatestAndroidVersionFromReleases,
  selectStableRelease,
  type GitHubRelease,
} from "~/latest-release";

function release(
  version: string,
  assets: string[],
  options: Partial<GitHubRelease> = {},
): GitHubRelease {
  return {
    tag_name: `v${version}`,
    assets: assets.map((name) => ({ name })),
    prerelease: false,
    draft: false,
    ...options,
  };
}

describe("latest release external metadata", () => {
  it("selects the first complete stable desktop release and maps legacy Windows assets", () => {
    const complete = release("0.22.4", [
      "Paseo-0.22.4-arm64.dmg",
      "Paseo-x86_64.AppImage",
      "Paseo-Setup-0.22.4.exe",
    ]);
    expect(selectStableRelease([release("0.22.5", ["Paseo-0.22.5-arm64.dmg"]), complete])).toEqual({
      version: "0.22.4",
      linuxAppImageAsset: "Paseo-x86_64.AppImage",
      windowsX64Asset: "Paseo-Setup-0.22.4.exe",
      windowsArm64Asset: null,
    });
  });

  it("rejects prereleases, drafts, malformed assets, and missing stable desktop releases", () => {
    const assets = [
      "Paseo-0.22.4-arm64.dmg",
      "Paseo-0.22.4-x86_64.AppImage",
      "Paseo-Setup-0.22.4-x64.exe",
    ];
    expect(() =>
      selectStableRelease([release("0.22.4-beta.1", assets, { prerelease: true })]),
    ).toThrow("no ready GitHub release found");
    expect(() => selectStableRelease([release("0.22.4", assets, { draft: true })])).toThrow(
      "no ready GitHub release found",
    );
    expect(() => selectStableRelease([release("0.22.4", ["Paseo-0.22.4-arm64.dmg"])])).toThrow(
      "no ready GitHub release found",
    );
  });

  it("accepts only stable semver Android assets and ignores drafts/prereleases", () => {
    expect(
      getLatestAndroidVersionFromReleases([
        release("0.22.6-beta.1", ["paseo-v0.22.6-beta.1-android.apk"], { prerelease: true }),
        release("0.22.5", ["paseo-v0.22.5-android.apk"]),
      ]),
    ).toBe("0.22.5");
    expect(() =>
      getLatestAndroidVersionFromReleases([
        release("0.22.5", ["paseo-v0.22.4-android.apk"]),
        release("0.22.6", ["paseo-v0.22.6-android.apk"], { draft: true }),
      ]),
    ).toThrow("no stable GitHub release with an Android APK found");
  });
});
