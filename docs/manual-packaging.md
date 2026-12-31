# Manual Packaging

Every packaging and deployment workflow in this fork is manual. Pushing to `main` or a version tag does not build, publish, or deploy anything. `CI` is manual too.

## Portal release console

Open **发布日志与管理** on the portal (`/releases/`). Select destinations and enter a stable version. Preflight shows this checkout’s pending files, unpushed commits and open PRs against `main`. It cannot see unsaved work or unpushed changes on other computers. Review the file list: **提交上述全部变更** includes untracked files. **仅使用远端** excludes this checkout’s edits. Neither choice merges PRs. If the remote workflows lack the commit guard, publish the workflow changes first or include them in the reviewed push.

New versions update the workspace manifests, lockfile and native version, then push `main` and the new tag together. Review generated notes before submitting. A rebuild needs separate confirmation. The console shows the previous results and compares the tagged source with remote `main`. Only selected release assets can be replaced. A failed destination does not roll back other destinations. Check Actions before retrying a lost dispatch receipt.

Select both desktop platforms for automatic updates. A single-platform upload only changes installers; the standard desktop finalizer requires both manifests. Desktop portal links update per verified platform when requested. Android builds the ARM64 APK locally, in parallel with desktop and HarmonyOS. Open the job to follow dependency installation, Gradle, signing and upload. APK upload waits for any selected desktop job to finish writing to the same Release. The portal download changes only after the public GitHub asset passes its digest check.

If `main` has advanced but still carries the same version, use **仅重新检查失败项** to narrow a mixed selection. Only failed destinations with unchanged release inputs can retry from the reviewed `main` commit. The original tag stays pinned; both commits are checked again before publishing. Build tooling can change even when the app sources have not. If the source changed or cannot be verified, use **使用 v… 重新检查** for a new version. Neither check publishes anything.

When Android is pending after a verified upload, open **处理草稿** in the batch or the Android log. Choose **保留草稿** to wait for desktop, or review the APK digest and release notes, enter the tag and confirm **公开 Android 并同步门户**. This reuses the uploaded APK without rebuilding or replacing the desktop latest release. If GitHub is already public, use **仅同步门户下载**. Resolve mixed or ambiguous drafts on GitHub. **重新核对说明** checks the original Actions run and release body without publishing or rerunning the workflow. Do not retry successful destinations. Docker is not a portal target.

**Daemon / CLI** checks all seven tarballs against GitHub Packages before publishing. A retry reuses matching SHA-512 digests and publishes only missing versions. A different digest requires a new version; do not delete or overwrite existing packages. An E409 during publication is not an install failure.

Local installation is optional. The installer uses the seven tarballs from the verified Actions run, not `latest` or a shared npm login. Each selected user gets a separate global install and service check. If `ETARGET` persists after the installer refreshes package metadata, check the named dependency on that user’s configured registry. Do not republish the seven tarballs or clear the whole cache. Replacing a supervisor interrupts its sessions. The controllers for the workspace and port 6767 each require a second confirmation and can be skipped. If a daemon has changed since preflight, verify its home and PID before starting over.

### HarmonyOS invitation tests

In **鸿蒙发布配置 → 服务账号** (`/releases/harmony`), import the original `*private.json` from a Huawei Connect API service account authorized for this app. Leave App ID empty for lookup by bundle name. Verify access, select the existing external invitation group and save. The check reads the app ID, versions and groups; it does not test write permissions or submit a build. [Signing](harmonyos.md#signing) is separate.

Before submitting, review the group and any draft ID. Invitations run from submission through the end of the corresponding day two months later (Beijing time), with AppGallery test-area visibility, a share link and tester notifications. The console requests invitation review only, with store self-check (上架自检) off. Tester notifications are separate. A retry can reuse a single unbound invitation draft for this app and version only when the console can confirm the opt-out. AGC sets this option at creation, so check older drafts in the Huawei console. If the draft is ambiguous or a package is already attached, check AGC before retrying. Error `203489281` means field validation failed, not a permissions failure.

To rotate the key, select the new file and verify it before saving. Leaving the file empty reuses the saved key. A failed check leaves the prior configuration in place. Removing it stops automated uploads and review tracking; revoke the key separately in Huawei's console. Never put the private file in the repository, a release note, or an agent prompt.

Under **签名文件** (`/releases/harmony#signing`), upload the original `.p12`, its matching release certificate chain (`.cer`) and AppGallery release profile (`.p7b`) for `sh.paseo.app`. Choose **自动验证并保存**. The manager reuses credentials only for a byte-identical keystore. It matches the key’s public key to the release certificate, even when the keystore still has the original self-signed certificate. Enter a password or alias only when prompted. The manager holds the three files encrypted in memory for up to ten minutes, scoped to this login. Follow-up requests send the missing fields without re-uploading the files. If the upload expires, click **自动验证并保存** again. A certificate mismatch needs the correct files, not another password. Keep the original keystore and passwords backed up separately. The portal cannot export them. The manager signs the worker’s unsigned APP using the verified upload. It does not read a checkout owner’s home directory.

Without a valid signing set, select **继续打未签名 HAP** to skip AGC for HarmonyOS. Selecting only HarmonyOS in this mode builds the current remote `main` version without pushing code or creating tags. Other selected destinations still publish normally. Download the unsigned HAP from the batch or job detail while signed in. Only the last three are kept. Sign it before installing on a device.

### Portal host

Keep `scripts/release-console/` outside the web root. Install console files and Node 22.20, `gh` and `unzip` under `/opt/qdl-release` or on the service PATH. Install the supplied units under `/etc/systemd/system`. Enable `qdl-worker.socket`, `qdl-release-mcp.socket`, `qdl-release.service` and a `qdl-install@USER.socket` for each managed CLI owner. Review `RELEASE_CHECKOUT`, the Android SDK and JDK paths when changing hosts. The build worker runs as the checkout owner. Never run the web service or a package installer as root.

Give the worker its own writable `TMPDIR`, `npm_config_cache` and `GRADLE_USER_HOME` on the build volume. Include that volume in the unit’s `ReadWritePaths`. Install `scripts/release-console/qdl-android.gradle` as `$GRADLE_USER_HOME/init.d/qdl-ratex.gradle` for this worker only. It tries the Gradle cache first. A cache miss needs network access; keep the last successful build’s cache. Never configure offline mode globally.

Define the allowed accounts in root-owned `/etc/qdl-release/users.json`, keyed by login name. Each record contains `prefix` (global npm prefix), `node` (Node prefix), `home` (active daemon data directory), all relative to the user’s home, and `primary: true` for protected instances. Example: `{"alice":{"prefix":".npm-global","node":".local/node","home":".paseo","primary":true}}`. Do not switch data homes during upgrades.

Install the Release SDK’s `toolchains/lib/hap-sign-tool.jar` as `/opt/qdl-release/hap-sign-tool.jar` (root-owned, read-only to the service). Install `HarmonyKey.java` alongside the manager scripts. The manager needs a full JDK 21 and OpenSSL on PATH, a private writable `HAP_DIR` on the build volume (default: `STATE_DIRECTORY/haps`), and the updated `portal.nginx.conf` for signing uploads. Keep `PrivateTmp` enabled to isolate temporary signing files.

To reuse a prior local signing configuration on first upload, an operator can provision a systemd encrypted credential named `harmony-local.json` with `sha256` (lowercase hex digest of the original `.p12`), `keyAlias`, `keystorePwd` and `keyPwd`. Bind it using `LoadCredentialEncrypted`. Do not include the keystore itself or put passwords in the unit. The portal still requires all three files. Remove the host credential separately to retire this fallback.

Before enabling the manager, provision `/etc/qdl-release/harmony.key` once with 32 random bytes (binary, root-owned, mode `0600`). Systemd passes the key as a credential. Back it up separately from the encrypted SQLite settings. Replacing it prevents the manager from reading existing credentials. Hosts with an existing `agc-private.json` and `harmony.json` in that directory retain file-managed, read-only configuration.

Run `node scripts/release-console/mcp.mjs` as a local stdio MCP server from a checkout with dependencies installed. The workspace account’s private socket supports `release_list`, `release_check`, `release_status`, `release_logs`, `release_create` and `release_retry`. Create and retry produce pending plans, never a publish or restart. Load a plan in the portal, review it and approve there. Do not give the MCP process a portal password.

The portal vhost includes `portal.nginx.conf` behind HTTPS. The manager uses systemd credentials for GitHub Actions and Contents access. Back up the private SQLite ledger with SQLite’s backup API. For first setup only, pipe a random password of at least 20 characters into `node server.mjs init` as the service user with `STATE_DIRECTORY` set. Sign in as `release-admin` and change the password. Upgrade only when the queue is idle; restarting `qdl-release.service` invalidates browser sessions. Do not restart Paseo to update the portal.

## Before you start

Open the repository's **Actions** tab. Select a workflow, choose **Run workflow**, and set **Use workflow from** to the ref that contains the code you want to build. Use `main` for the current fork release.

Artifacts are available from the workflow run page. Desktop artifacts normally expire after seven days.

## Windows

1. Open **Actions** -> **Desktop Release** -> **Run workflow**.
2. Set:

```text
Use workflow from: main
tag: v0.9.0-beta.2
platform: windows
checkout_ref: main
publish: false
rollout_hours: 0
```

The run produces:

- `desktop-windows-installers`: x64 and arm64 NSIS `.exe` installers.
- `desktop-windows`: the full Windows release directory.

The artifacts are unsigned unless Windows signing secrets are configured. SmartScreen can warn on unsigned installers.

CLI equivalent:

```bash
gh workflow run desktop-release.yml \
  -R ggNoob-Team/JianShan \
  --ref main \
  -f tag=v0.9.0-beta.2 \
  -f platform=windows \
  -f checkout_ref=main \
  -f publish=false \
  -f rollout_hours=0
```

## macOS

1. Open **Actions** -> **Desktop Release** -> **Run workflow**.
2. Set `platform` to `macos`.

```text
Use workflow from: main
tag: v0.9.0-beta.2
platform: macos
checkout_ref: main
publish: false
rollout_hours: 0
```

The run produces:

- `desktop-macos-arm64`: `Paseo-<version>-arm64.dmg`.

Intel macOS is not packaged by `Desktop Release`.

Without `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID`, the DMG is unsigned and not notarized. Gatekeeper can warn.

CLI equivalent:

```bash
gh workflow run desktop-release.yml \
  -R ggNoob-Team/JianShan \
  --ref main \
  -f tag=v0.9.0-beta.2 \
  -f platform=macos \
  -f checkout_ref=main \
  -f publish=false \
  -f rollout_hours=0
```

## Android APK

Use the release console for local ARM64 builds. For a separate CI build, use **Android APK Build**. The EAS-based **Android APK Release** workflow is manual too, but it requires an Expo token and access to the upstream EAS project.

1. Open **Actions** -> **Android APK Build** -> **Run workflow**.
2. Set:

```text
Use workflow from: main
version: 0.9.0-beta.2
architectures: arm64-v8a
```

The run produces the `android-apk` artifact. The default build is arm64-only and installable on current Android phones.

For a universal APK, set `architectures` to a comma-separated list such as:

```text
arm64-v8a,armeabi-v7a,x86_64
```

The fork workflow signs the APK with the Expo-generated debug keystore. It is not suitable for Play Store publishing or upgrading an app installed from the official Paseo release.

CLI equivalent:

```bash
gh workflow run android-apk-build.yml \
  -R ggNoob-Team/JianShan \
  --ref main \
  -f version=0.9.0-beta.2 \
  -f architectures=arm64-v8a
```

### Local WSL build

Use this path when the GitHub runner is unavailable or repeatedly canceled. The helper detects JDK 17 and the Android SDK, regenerates the native project when needed, downloads Gradle when its wrapper cannot reach the distribution server, and writes a versioned APK to `$HOME/paseo-artifacts`.

Gradle may auto-install additional NDK or build-tools versions required by individual native modules. Keep the accepted SDK licenses under `$ANDROID_HOME/licenses`.

```bash
./scripts/build-android-apk.sh
```

The default build is arm64-only and reuses an existing `packages/app/android` project. Use `--clean` after changing native configuration, or `--sync` to regenerate without deleting build outputs.

```bash
./scripts/build-android-apk.sh --clean
./scripts/build-android-apk.sh --architectures arm64-v8a,armeabi-v7a
./scripts/build-android-apk.sh --skip-deps --no-daemon
./scripts/build-android-apk.sh --install
```

The first cold build can take 30-40 minutes because Gradle compiles the native modules and packages the JavaScript bundle. A no-op incremental build with unchanged tasks takes about a minute. Later builds reuse `~/.gradle` and the generated Android project.

The output path is printed at the end of the run. The default path is:

```text
$HOME/paseo-artifacts/paseo-<version>-android-<abi>.apk
```

Every local build publishes itself to the fork's download page. The new APK replaces `https://paseo.zxyz.app/apk/paseo-latest.apk`, and `/apk/latest.json` gets its version, size, sha256, and timestamps; `https://paseo.zxyz.app/#download` renders that JSON. Pass `--no-publish` for a local-only build, or run `./scripts/publish-android-apk.sh` to publish an older artifact later. When the site root (`/www/wwwroot/paseo.zxyz.app`, override with `PASEO_APK_WEB_ROOT`) is missing, the build logs the publish command instead of failing.

## Web

Use **Deploy App** for the browser app. It deploys the current `packages/app` web export to the fork's Cloudflare Pages project `paseo-app`.

1. Open **Actions** -> **Deploy App** -> **Run workflow**.
2. Select `main` and run it.

The production Pages URL is:

```text
https://paseo-app-8wq.pages.dev
```

The workflow reads these repository settings:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

CLI equivalent:

```bash
gh workflow run deploy-app.yml \
  -R ggNoob-Team/JianShan \
  --ref main
```

Do not use **Deploy Website** for the app web client. It deploys the marketing site through Cloudflare Workers and needs a different account, KV namespace, and Workers token configuration.

## Publishing a GitHub Release

`Desktop Release` creates a GitHub Release only when `platform=all` and `publish=true` are used together. The release starts as a draft and is published after every platform manifest is available.

```text
Use workflow from: main
tag: v0.9.0-beta.3
platform: all
checkout_ref: main
publish: true
rollout_hours: 0
```

This builds Windows and macOS arm64 desktop artifacts. It does not build Linux or Intel macOS packages. It does not build the Android APK; run **Android APK Build** separately if the release needs an APK asset.

For a single-platform retry against an existing draft release, follow the release workflow notes in [release.md](release.md).

## CI

CI is manual now. Use **Actions** -> **CI** -> **Run workflow** when you want to run the full quality and test matrix. CI does not create release artifacts.
