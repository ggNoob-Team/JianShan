import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createTempDir } from "../../test-utils/temp-dir.js";
import { describe, expect, test } from "vitest";
import { runGitCommand } from "../../utils/run-git-command.js";
import { ManagedPluginSources } from "./managed-source.js";

async function commit(repository: string, message: string): Promise<string> {
  await runGitCommand(["add", "-A"], { cwd: repository });
  await runGitCommand(["commit", "-m", message], { cwd: repository });
  return (await runGitCommand(["rev-parse", "HEAD"], { cwd: repository })).stdout.trim();
}

async function createPluginRepository(): Promise<string> {
  const repository = await createTempDir("paseo-managed-plugin-repo-b70d-");
  await runGitCommand(["init", "-b", "main"], { cwd: repository });
  await runGitCommand(["config", "user.name", "Paseo Lane B70d"], { cwd: repository });
  await runGitCommand(["config", "user.email", "lane-b70d@example.invalid"], {
    cwd: repository,
  });
  await writeFile(
    path.join(repository, "paseo-plugin.json"),
    JSON.stringify({ id: "managed-lane" }),
  );
  await writeFile(path.join(repository, "index.server.ts"), "export default () => () => {};\n");
  await commit(repository, "initial");
  return repository;
}

describe("managed plugin source lane B70d", () => {
  test("installs, describes, detects updates, and removes a local Git source", async () => {
    const repository = await createPluginRepository();
    const home = await createTempDir("paseo-managed-plugin-home-b70d-");
    const remote = pathToFileURL(repository).href;
    const sources = new ManagedPluginSources(home);
    const initial = (await runGitCommand(["rev-parse", "HEAD"], { cwd: repository })).stdout.trim();

    let candidate = await sources.prepareInstall({ source: remote });
    expect(candidate.record).toEqual({ kind: "git", remote });
    expect(candidate.defaultId).toBe("managed-lane");
    candidate = await sources.place("managed-lane", candidate);
    sources.commit("managed-lane", candidate.record);

    expect(await sources.describe("managed-lane", candidate.directory)).toMatchObject({
      identity: { kind: "git", remote },
      currentRevision: expect.stringMatching(/^[0-9a-f]{40}$/),
    });
    expect(await sources.status("managed-lane", candidate.directory)).toMatchObject({
      currentCommit: initial,
      updateAvailable: false,
    });

    await writeFile(path.join(repository, "revision.txt"), "second\n");
    const latest = await commit(repository, "second");
    expect(await sources.status("managed-lane", candidate.directory)).toMatchObject({
      latestCommit: latest,
      updateAvailable: true,
    });

    await sources.remove("managed-lane");
    expect(await sources.describe("managed-lane", candidate.directory)).toEqual({
      identity: { kind: "directory", path: path.resolve(candidate.directory) },
    });
    expect(await readFile(path.join(repository, "revision.txt"), "utf8")).toBe("second\n");
    await expect(sources.prepareInstall({ source: remote, ref: "-bad" })).rejects.toThrow(
      "Plugin Git ref cannot start with '-'",
    );
  });

  test("discards a staged installation without touching the source repository", async () => {
    const repository = await createPluginRepository();
    const home = await createTempDir("paseo-managed-plugin-discard-b70d-");
    const sources = new ManagedPluginSources(home);
    const candidate = await sources.prepareInstall({ source: pathToFileURL(repository).href });

    await sources.discard(candidate);
    expect(await readFile(path.join(repository, "index.server.ts"), "utf8")).toContain(
      "export default",
    );
    expect(await sources.describe("not-installed", repository)).toEqual({
      identity: { kind: "directory", path: path.resolve(repository) },
    });
  });
});
