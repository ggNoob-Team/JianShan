import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import pathModule from "node:path";
import test from "node:test";
import { load } from "js-yaml";
import {
  checkForUpdate,
  acknowledgeUpdate,
} from "../skills/paseo-archify/scripts/check-update.mjs";
import {
  DEFAULT_MANIFEST_URL,
  EXPECTED_REPOSITORY,
  SKILL_ID,
  UpdateContractError,
  compareSemver,
  isStableCoreVersion,
  parseSemver,
  releaseChannelForVersion,
  validateCanonicalUtcTimestamp,
  validateLocalRelease,
  validateReleaseNotesUrl,
  validateStableUpdateManifest,
} from "../skills/paseo-archify/scripts/update-contract.mjs";
import { getGitHubRelease, getReleaseLookupTag } from "./github-release.mjs";
import { runWithRetry } from "./npm-retry.mjs";
import { collectAssets, uploadWithRetry } from "./upload-release-assets.mjs";
import { stampRollout } from "./stamp-rollout.mjs";

const trustedVersion = "1.2.3";
const trustedReleaseNotes = `${EXPECTED_REPOSITORY}/releases/tag/v${trustedVersion}`;

function localRelease(version = "1.0.0") {
  return {
    schemaVersion: 1,
    skillId: SKILL_ID,
    channel: "stable",
    version,
    source: { repository: EXPECTED_REPOSITORY },
    updateManifestUrl: DEFAULT_MANIFEST_URL,
  };
}

function stableManifest(version = trustedVersion) {
  return {
    schemaVersion: 1,
    skillId: SKILL_ID,
    channel: "stable",
    version,
    publishedAt: "2026-01-02T03:04:05Z",
    source: {
      repository: EXPECTED_REPOSITORY,
      ref: `v${version}`,
      treeSha: "a".repeat(40),
    },
    artifact: { sha256: "b".repeat(64) },
    summary: "Archify update with safer offline validation.",
    releaseNotes: `${EXPECTED_REPOSITORY}/releases/tag/v${version}`,
    severity: "security",
  };
}

function makeTempDirectory(prefix) {
  return mkdtempSync(pathModule.join(tmpdir(), prefix));
}

test("update contract accepts trusted manifests and rejects identity, time, and URL drift", () => {
  const parsed = parseSemver("1.2.3-beta.4+build.9");
  assert.deepEqual(parsed, {
    core: ["1", "2", "3"],
    prerelease: ["beta", "4"],
    build: ["build", "9"],
  });
  assert.equal(compareSemver("1.2.3-beta.9", "1.2.3-beta.10"), -1);
  assert.equal(compareSemver("1.2.3", "1.2.3-rc.1"), 1);
  assert.equal(releaseChannelForVersion("1.2.3-beta.1"), "development");
  assert.equal(isStableCoreVersion("1.2.3"), true);
  assert.equal(isStableCoreVersion("1.2.3+build.1"), false);
  assert.equal(isStableCoreVersion("1.2.3-beta.1"), false);

  assert.equal(validateCanonicalUtcTimestamp("2026-01-02T03:04:05Z"), "2026-01-02T03:04:05Z");
  assert.equal(validateReleaseNotesUrl(trustedReleaseNotes, trustedVersion), trustedReleaseNotes);
  assert.deepEqual(validateLocalRelease(localRelease()), localRelease());
  assert.deepEqual(validateStableUpdateManifest(stableManifest()), stableManifest());

  assert.throws(() => parseSemver("1.2.03"), UpdateContractError);
  assert.throws(
    () => validateCanonicalUtcTimestamp("2026-02-30T03:04:05Z"),
    /real UTC calendar instant/,
  );
  assert.throws(
    () => validateReleaseNotesUrl("https://example.test/release", trustedVersion),
    /exact trusted release path/,
  );
  assert.throws(
    () => validateReleaseNotesUrl(trustedReleaseNotes, "1.2.3-beta.1"),
    /stable core version/,
  );
  assert.throws(
    () => validateLocalRelease({ ...localRelease(), channel: "development" }),
    /channel/,
  );
  assert.throws(
    () => validateStableUpdateManifest({ ...stableManifest(), summary: "bad\u202e" }),
    /release summary/,
  );
  assert.throws(
    () =>
      validateStableUpdateManifest({
        ...stableManifest(),
        source: { ...stableManifest().source, treeSha: "short" },
      }),
    /immutable stable release identity/,
  );
});

test("offline update checker persists an available candidate and acknowledges it", async () => {
  const directory = makeTempDirectory("paseo-archify-update-laneP70f-");
  try {
    const releasePath = pathModule.join(directory, "skill-release.json");
    const cacheDirectory = pathModule.join(directory, "cache");
    writeFileSync(releasePath, `${JSON.stringify(localRelease())}\n`);
    const manifest = stableManifest("1.2.3");
    const fetchImpl = async (url, options) => {
      assert.equal(url, DEFAULT_MANIFEST_URL);
      assert.equal(options.method, "GET");
      assert.equal(options.headers.accept, "application/json");
      return new Response(JSON.stringify(manifest), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const available = await checkForUpdate({
      releasePath,
      cacheDirectory,
      fetchImpl,
      now: () => 1_700_000_000_000,
      random: () => 0.5,
      timeoutMs: 100,
    });
    assert.deepEqual(
      {
        status: available.status,
        installedVersion: available.installedVersion,
        latestVersion: available.latestVersion,
        severity: available.severity,
      },
      {
        status: "update_available",
        installedVersion: "1.0.0",
        latestVersion: "1.2.3",
        severity: "security",
      },
    );
    assert.match(available.eventKey, /^archify@sha256:[a-f0-9]{64}$/);

    const acknowledged = await acknowledgeUpdate({
      releasePath,
      cacheDirectory,
      eventKey: available.eventKey,
      monotonicNow: () => 10,
    });
    assert.deepEqual(acknowledged, { status: "acknowledged", eventKey: available.eventKey });

    const afterAcknowledgement = await checkForUpdate({
      releasePath,
      cacheDirectory,
      fetchImpl: async () => {
        throw new Error("network should not be consulted while the cache is fresh");
      },
      now: () => 1_700_000_000_001,
      random: () => 0,
      timeoutMs: 100,
    });
    assert.deepEqual(afterAcknowledgement, { status: "silent", reason: "already-notified" });
    assert.deepEqual(
      await acknowledgeUpdate({ releasePath, cacheDirectory, eventKey: "not-an-event" }),
      { status: "silent", reason: "invalid-acknowledgement" },
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("offline update checker classifies unavailable runtime, invalid release, and failed manifest", async () => {
  assert.deepEqual(await checkForUpdate({ fetchImpl: null }), {
    status: "silent",
    reason: "runtime-unavailable",
  });

  const directory = makeTempDirectory("paseo-archify-update-failure-laneP70f-");
  try {
    const releasePath = pathModule.join(directory, "invalid-release.json");
    const cacheDirectory = pathModule.join(directory, "cache");
    writeFileSync(releasePath, JSON.stringify({ ...localRelease(), channel: "development" }));
    assert.deepEqual(
      await checkForUpdate({ releasePath, cacheDirectory, fetchImpl: async () => new Response() }),
      { status: "silent", reason: "invalid-local-release" },
    );

    writeFileSync(releasePath, `${JSON.stringify(localRelease())}\n`);
    const failed = await checkForUpdate({
      releasePath,
      cacheDirectory,
      fetchImpl: async () => new Response("busy", { status: 503 }),
      now: () => 1_700_000_000_000,
      random: () => 0,
      timeoutMs: 100,
    });
    assert.deepEqual(failed, { status: "silent", reason: "check-failed" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("release and retry helpers transform local manifests and preserve retry order", async () => {
  const directory = makeTempDirectory("paseo-archify-support-laneP70f-");
  try {
    const manifestPath = pathModule.join(directory, "latest.yml");
    writeFileSync(manifestPath, "version: 1.0.0\nfiles:\n  - url: paseo.zip\nunknown: keep\n");
    stampRollout({ releaseDate: "2026-01-02T03:04:05.000Z", rolloutHours: 24 }, [manifestPath]);
    const stamped = load(readFileSync(manifestPath, "utf8"));
    const parsedReleaseDate =
      stamped.releaseDate instanceof Date
        ? stamped.releaseDate.toISOString()
        : String(stamped.releaseDate);
    assert.deepEqual(
      {
        releaseDate: parsedReleaseDate,
        rolloutHours: stamped.rolloutHours,
        unknown: stamped.unknown,
      },
      { releaseDate: "2026-01-02T03:04:05.000Z", rolloutHours: 24, unknown: "keep" },
    );
    assert.throws(() => stampRollout({}, [manifestPath]), /at least one/);

    writeFileSync(pathModule.join(directory, "paseo.apk"), "apk");
    writeFileSync(pathModule.join(directory, "latest.yml"), "manifest");
    writeFileSync(pathModule.join(directory, "notes.txt"), "notes");
    assert.deepEqual(
      collectAssets(directory).map((filePath) => pathModule.basename(filePath)),
      ["notes.txt", "paseo.apk"],
    );

    const retryAttempts = [];
    const retrySleeps = [];
    const retryResult = await runWithRetry(["run", "offline"], {
      attempts: 3,
      backoffMs: 10,
      run: async (args) => {
        retryAttempts.push(args.join(" "));
        return retryAttempts.length === 3 ? 0 : 7;
      },
      sleep: async (delay) => retrySleeps.push(delay),
    });
    assert.equal(retryResult, 0);
    assert.deepEqual(retryAttempts, ["run offline", "run offline", "run offline"]);
    assert.deepEqual(retrySleeps, [10, 20]);

    const uploads = [];
    const uploadSleeps = [];
    const uploadResult = await uploadWithRetry(
      { release: "v1.0.0", files: ["a.apk", "b.zip"], repo: "owner/repo" },
      {
        attempts: 2,
        backoffMs: 5,
        upload: async (request) => {
          uploads.push(request);
          return request.file === "a.apk" &&
            uploads.filter(({ file }) => file === "a.apk").length === 1
            ? 1
            : 0;
        },
        sleep: async (delay) => uploadSleeps.push(delay),
      },
    );
    assert.equal(uploadResult, 0);
    assert.deepEqual(
      uploads.map(({ file }) => file),
      ["a.apk", "a.apk", "b.zip"],
    );
    assert.deepEqual(uploadSleeps, [5]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("GitHub release lookup handles direct, draft fallback, and release tag forms offline", () => {
  const direct = getGitHubRelease("owner/repo", "v1.0.0", () =>
    JSON.stringify({ id: 4, tag_name: "v1.0.0" }),
  );
  assert.deepEqual(direct, { id: 4, tag_name: "v1.0.0" });

  const calls = [];
  const fallback = getGitHubRelease("owner/repo", "v1.0.1", (_command, args) => {
    calls.push(args);
    if (calls.length === 1) {
      const error = new Error("not found");
      error.stderr = "HTTP 404";
      throw error;
    }
    return JSON.stringify([{ id: 9, name: "Paseo v1.0.1", draft: true }]);
  });
  assert.deepEqual(fallback, { id: 9, name: "Paseo v1.0.1", draft: true });
  assert.equal(calls.length, 2);
  assert.match(calls[1][1], /releases\?per_page=100/);

  const draft = { draft: true, html_url: "https://github.com/owner/repo/releases/tag/v2.0.0" };
  assert.equal(getReleaseLookupTag(draft), "v2.0.0");
  assert.equal(getReleaseLookupTag({ draft: false, tag_name: "v1.0.0" }), "v1.0.0");
  assert.throws(
    () =>
      getGitHubRelease("owner/repo", "v1.0.2", () => {
        const error = new Error("server error");
        error.stderr = "HTTP 500";
        throw error;
      }),
    /server error/,
  );
});
