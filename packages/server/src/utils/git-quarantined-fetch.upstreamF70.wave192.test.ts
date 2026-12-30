import { existsSync } from "node:fs";
import { link, mkdir, readFile, readdir, utimes, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTempDir } from "../test-utils/temp-dir.js";
import {
  runQuarantinedGitFetch,
  type QuarantinedGitFetchOptions,
} from "./git-quarantined-fetch.js";
import type { GitCommandOptions, GitCommandResult, RunGitCommand } from "./run-git-command.js";
import type { GitVersion } from "./git-version.js";

// Never inspect the host namespace or execute Git. Apart from one injected link
// failure, object migration and cleanup use the real filesystem in a test root.
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, readlink: async () => "pid:[fixture]", link: vi.fn(fs.link) };
});
vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();
  return { ...os, hostname: () => "fixture" };
});
vi.mock("./run-git-command.js", () => ({
  runGitCommand: () => {
    throw new Error("Unexpected Git invocation");
  },
}));

const zero = "0".repeat(40);
const old = "1".repeat(40);
const tip = "2".repeat(40);
const other = "3".repeat(40);
const main = "refs/remotes/origin/main";
const topic = "refs/remotes/origin/topic";
const obsolete = "refs/remotes/origin/old";
const tag = "refs/tags/v1";
const fastForward = `  ${old} ${tip} ${main}`;
const prune = `- ${other} ${zero} ${obsolete}`;
const createTopic = `* ${zero} ${other} ${topic}`;
const updateMain = `update ${main}\0${tip}\0${old}\0`;
const deleteOld = `delete ${obsolete}\0${other}\0`;
const updateTopic = `update ${topic}\0${other}\0${zero}\0`;
const quietFetch = [
  "-c",
  "maintenance.auto=false",
  "-c",
  "gc.auto=0",
  "-c",
  "fetch.writeCommitGraph=false",
  "fetch",
];
const refspec = "+refs/heads/*:refs/remotes/origin/*";
const destination = ["--prune", "--no-recurse-submodules", "origin", refspec];
const modern: GitVersion = { major: 2, minor: 41, patch: 0 };
const legacy: GitVersion = { major: 2, minor: 40, patch: 3 };

function result(stdout = "", overrides: Partial<GitCommandResult> = {}): GitCommandResult {
  return { stdout, stderr: "", truncated: false, exitCode: 0, signal: null, ...overrides };
}
function stagePath(options: GitCommandOptions, objects: string) {
  const stage = options.envOverlay?.GIT_OBJECT_DIRECTORY;
  if (
    !stage ||
    dirname(stage) !== objects ||
    !basename(stage).startsWith("tmp_objdir-paseo-fetch-")
  ) {
    throw new Error(`Expected private staging under ${objects}, received ${stage}`);
  }
  return stage;
}

async function fixture() {
  const cwd = await createTempDir("fetch-isolation-");
  const objects = join(cwd, "object store");
  await mkdir(objects);
  const run = vi.fn<RunGitCommand>(async (args) => {
    throw new Error(`Unexpected runner call: ${args.join(" ")}`);
  });
  const beforePublishRefs = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const envOverlay = { GIT_TERMINAL_PROMPT: "0", GIT_ALTERNATE_OBJECT_DIRECTORIES: "" };
  const options: QuarantinedGitFetchOptions = {
    cwd,
    remote: "origin",
    prune: true,
    refspecs: [refspec],
    timeout: 1234,
    objectsDir: objects,
    run,
    beforePublishRefs,
    envOverlay,
  };
  function fetchPlan(version: GitVersion | null = modern) {
    return runQuarantinedGitFetch(options, { readGitVersion: async () => version });
  }
  // Simulate a download even for invalid plans: a rejection must remove real staged bytes.
  function transfer(response: GitCommandResult) {
    run.mockImplementationOnce(async (_args, request) => {
      const stage = stagePath(request, objects);
      await mkdir(join(stage, "aa"));
      await writeFile(join(stage, "aa", "loose"), "downloaded");
      return response;
    });
  }
  return { cwd, objects, run, options, beforePublishRefs, envOverlay, fetchPlan, transfer };
}

beforeEach(() => {
  vi.stubEnv("GIT_OBJECT_DIRECTORY", undefined);
  vi.stubEnv("GIT_ALTERNATE_OBJECT_DIRECTORIES", undefined);
  vi.mocked(link).mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("quarantined object transfer and publication", () => {
  it("separates staging from publication, promotes packs before indexes, and prunes before creating refs", async () => {
    const f = await fixture();
    const pack = join(f.objects, "pack");
    await mkdir(join(f.objects, "aa"));
    await writeFile(join(f.objects, "aa", "existing"), "original");
    f.options.reflogMessage = "refresh review branches";
    const order: string[] = [];
    f.run.mockImplementationOnce(async (_args, request) => {
      const stage = stagePath(request, f.objects);
      order.push("transfer");
      await mkdir(join(stage, "aa"));
      await writeFile(join(stage, "aa", "existing"), "do not replace");
      await writeFile(join(stage, "aa", "new"), "object");
      await mkdir(join(stage, "zz"));
      await writeFile(join(stage, "zz", "other"), "not an object");
      await mkdir(join(stage, "pack"));
      for (const name of [
        "pack-one.idx",
        "pack-one.pack",
        "pack-one.promisor",
        "pack-one.keep",
        "tmp_pack",
      ])
        await writeFile(join(stage, "pack", name), name);
      return result(
        [
          fastForward,
          prune,
          `* ${zero} ${tip} ${tag}`,
          `t ${zero} ${tip} ${tag}`,
          `= ${tip} ${tip} ${main}`,
          `* ${zero} ${other} FETCH_HEAD`,
          "",
        ].join("\n"),
      );
    });
    f.beforePublishRefs.mockImplementationOnce(async () => {
      order.push("checkpoint");
      expect(existsSync(pack)).toBe(false);
      expect(await readdir(join(f.objects, "aa"))).toEqual(["existing"]);
    });
    f.run
      .mockImplementationOnce(async () => {
        order.push("prune");
        expect(await readFile(join(pack, "pack-one.idx"), "utf8")).toBe("pack-one.idx");
        return result();
      })
      .mockImplementationOnce(async () => {
        order.push("update");
        return result();
      });
    expect(await f.fetchPlan()).toEqual({ objectsDir: f.objects });
    expect(order).toEqual(["transfer", "checkpoint", "prune", "update"]);
    const stage = stagePath(f.run.mock.calls[0][1], f.objects);
    const publish = ["update-ref", "--stdin", "-z", "-m", "refresh review branches"];
    expect(f.run.mock.calls).toEqual([
      [
        [...quietFetch, "--dry-run", "--porcelain", ...destination],
        {
          cwd: f.cwd,
          timeout: 1234,
          acceptExitCodes: [0, 1],
          maxOutputBytes: 64 * 1024 * 1024,
          envOverlay: {
            ...f.envOverlay,
            GIT_OBJECT_DIRECTORY: stage,
            GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(f.objects),
          },
        },
      ],
      [publish, { cwd: f.cwd, envOverlay: f.envOverlay, input: deleteOld }],
      [
        publish,
        {
          cwd: f.cwd,
          envOverlay: f.envOverlay,
          input: `${updateMain}update ${tag}\0${tip}\0${zero}\0`,
        },
      ],
    ]);
    expect(await readFile(join(f.objects, "aa", "existing"), "utf8")).toBe("original");
    expect(await readFile(join(f.objects, "aa", "new"), "utf8")).toBe("object");
    expect((await readdir(pack)).toSorted()).toEqual([
      "pack-one.idx",
      "pack-one.pack",
      "pack-one.promisor",
    ]);
    const promoted = vi
      .mocked(link)
      .mock.calls.map(([, target]) => String(target))
      .filter((target) => dirname(target) === pack);
    expect(promoted.at(-1)).toBe(join(pack, "pack-one.idx"));
    expect((await readdir(f.objects)).toSorted()).toEqual(["aa", "pack"]);
  });

  it("does not promote downloaded bytes for a no-op or a prune-only plan", async () => {
    const f = await fixture();
    f.transfer(result(`= ${old} ${old} ${main}\n* ${zero} ${other} FETCH_HEAD\n`));
    await f.fetchPlan();
    expect(f.beforePublishRefs).not.toHaveBeenCalled();
    expect(f.run).toHaveBeenCalledTimes(1);
    expect(await readdir(f.objects)).toEqual([]);
    f.transfer(result(prune));
    f.run.mockResolvedValueOnce(result());
    await f.fetchPlan();
    expect(f.beforePublishRefs).toHaveBeenCalledTimes(1);
    expect(f.run.mock.calls.slice(2)).toEqual([
      [
        ["update-ref", "--stdin", "-z", "-m", "fetch (paseo background fetch)"],
        { cwd: f.cwd, envOverlay: f.envOverlay, input: deleteOld },
      ],
    ]);
    expect(await readdir(f.objects)).toEqual([]);
  });

  it.each([
    {
      name: "malformed report",
      response: result(`${fastForward}\ninvalid`),
      message: 'Unrecognized git fetch --porcelain row: "invalid"',
    },
    {
      name: "inconsistent duplicate",
      response: result(`${fastForward}\n+ ${old} ${other} ${main}`),
      message: `Git fetch planned two different values for ${main}`,
    },
    {
      name: "truncated report",
      response: result(fastForward, { truncated: true }),
      message: "Quarantined git fetch output was truncated or interrupted",
    },
    {
      name: "interrupted transfer",
      response: result(fastForward, { signal: "SIGTERM", exitCode: null }),
      message: "Quarantined git fetch output was truncated or interrupted",
    },
    {
      name: "unconnected objects",
      response: result(fastForward, { exitCode: 1, stderr: "  connectivity check failed\n" }),
      message: "Git fetch failed (exit code: 1)\nconnectivity check failed",
    },
    {
      name: "rejections only",
      response: result(`! ${old} ${tip} ${main}`, { exitCode: 1 }),
      message: `Git fetch rejected ref updates: ${main}`,
    },
  ])("rejects $name without publishing or retaining staged data", async ({ response, message }) => {
    const f = await fixture();
    f.transfer(response);
    await expect(f.fetchPlan()).rejects.toMatchObject({ message });
    expect(f.beforePublishRefs).not.toHaveBeenCalled();
    expect(f.run).toHaveBeenCalledTimes(1);
    expect(await readdir(f.objects)).toEqual([]);
  });

  it("publishes only accepted changes on partial rejection and preserves the end of the diagnostic", async () => {
    const f = await fixture();
    const detail = "x".repeat(2300) + " final cause";
    f.transfer(
      result(`${fastForward}\n! ${old} ${tip} ${topic}\n! ${old} ${other} ${tag}`, {
        exitCode: 1,
        stderr: detail + "\n",
      }),
    );
    f.run.mockResolvedValueOnce(result());
    await expect(f.fetchPlan()).rejects.toMatchObject({
      message: `Git fetch rejected ref updates: ${topic}, ${tag}\n${detail.slice(-2048)}`,
    });
    expect(f.run.mock.calls.map(([, request]) => request.input)).toEqual([undefined, updateMain]);
    expect(f.beforePublishRefs).toHaveBeenCalledTimes(1);
    expect(await readdir(f.objects)).toEqual(["aa"]);
    expect(await readFile(join(f.objects, "aa", "loose"), "utf8")).toBe("downloaded");
  });

  it("honors the caller's object store override and keeps inherited alternates out of the live publication environment", async () => {
    const f = await fixture();
    const stale = join(f.cwd, "old store");
    await mkdir(stale);
    const inherited = join(f.cwd, "mirror");
    const env = { GIT_OBJECT_DIRECTORY: f.objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: inherited };
    f.options.envOverlay = env;
    f.options.objectsDir = stale;
    f.run.mockResolvedValueOnce(result("object store\n"));
    f.transfer(result(fastForward));
    f.run.mockResolvedValueOnce(result());
    expect(await f.fetchPlan()).toEqual({ objectsDir: f.objects });
    expect(f.run.mock.calls[0]).toEqual([
      ["rev-parse", "--git-path", "objects"],
      { cwd: f.cwd, envOverlay: env },
    ]);
    const stage = stagePath(f.run.mock.calls[1][1], f.objects);
    expect(f.run.mock.calls[1][1].envOverlay).toEqual({
      GIT_OBJECT_DIRECTORY: stage,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: `${JSON.stringify(f.objects)}${delimiter}${inherited}`,
    });
    expect(f.run.mock.calls[2][1]).toEqual({ cwd: f.cwd, envOverlay: env, input: updateMain });
    expect(await readdir(stale)).toEqual([]);
    expect(existsSync(stage)).toBe(false);
  });
});

describe("recovery after interruption or concurrent ref changes", () => {
  it("cancels at the publication checkpoint, discards the download, and retries with a fresh stage", async () => {
    const f = await fixture();
    const cancel = new AbortController();
    const reason = new Error("checkout closed during fetch");
    f.beforePublishRefs.mockImplementationOnce(async () => {
      cancel.abort(reason);
      cancel.signal.throwIfAborted();
    });
    f.transfer(result(fastForward));
    await expect(f.fetchPlan()).rejects.toBe(reason);
    expect(f.run).toHaveBeenCalledTimes(1);
    const discarded = stagePath(f.run.mock.calls[0][1], f.objects);
    expect(await readdir(f.objects)).toEqual([]);
    f.transfer(result(fastForward));
    f.run.mockResolvedValueOnce(result());
    expect(await f.fetchPlan()).toEqual({ objectsDir: f.objects });
    const retried = stagePath(f.run.mock.calls[1][1], f.objects);
    expect(retried).not.toBe(discarded);
    expect(f.beforePublishRefs).toHaveBeenCalledTimes(2);
    expect(f.run.mock.calls[2][1].input).toBe(updateMain);
    expect(await readFile(join(f.objects, "aa", "loose"), "utf8")).toBe("downloaded");
    expect(await readdir(f.objects)).toEqual(["aa"]);
  });

  it("re-reads the ref store on batch failure and never retries over another writer's update or creation", async () => {
    const f = await fixture();
    const race = "refs/remotes/origin/race";
    f.transfer(
      result(
        [fastForward, createTopic, `* ${zero} ${tip} ${race}`, `+ ${old} ${other} ${tag}`].join(
          "\n",
        ),
      ),
    );
    f.run
      .mockRejectedValueOnce(new Error("transaction conflicted"))
      .mockResolvedValueOnce(result(`${main}\0${other}\n${race}\0${old}\n${tag}\0${old}\n`))
      .mockResolvedValueOnce(result())
      .mockResolvedValueOnce(result());
    await expect(f.fetchPlan()).resolves.toEqual({ objectsDir: f.objects });
    const updateTag = `update ${tag}\0${other}\0${old}\0`;
    const batch = `${updateMain}${updateTopic}update ${race}\0${tip}\0${zero}\0${updateTag}`;
    expect(f.run.mock.calls.slice(1).map(([args, request]) => [args[0], request.input])).toEqual([
      ["update-ref", batch],
      ["for-each-ref", undefined],
      ["update-ref", updateTopic],
      ["update-ref", updateTag],
    ]);
    expect(f.run.mock.calls[2]).toEqual([
      ["for-each-ref", "--format=%(refname)%00%(objectname)"],
      { cwd: f.cwd, envOverlay: f.envOverlay },
    ]);
    expect(await readdir(f.objects)).toEqual(["aa"]);
  });

  it("preserves the first locked prune error but still attempts each independent update", async () => {
    const f = await fixture();
    f.transfer(result([prune, fastForward, createTopic].join("\n")));
    const locked = new Error("prune still locked");
    const refs = result(`${obsolete}\0${other}\n${main}\0${old}\n`);
    f.run
      .mockRejectedValueOnce(new Error("prune batch failed"))
      .mockResolvedValueOnce(refs)
      .mockRejectedValueOnce(locked)
      .mockRejectedValueOnce(new Error("update batch failed"))
      .mockResolvedValueOnce(refs)
      .mockRejectedValueOnce(new Error("main still locked"))
      .mockResolvedValueOnce(result());
    await expect(f.fetchPlan()).rejects.toBe(locked);
    expect(f.run.mock.calls.slice(1).map(([args, request]) => [args[0], request.input])).toEqual([
      ["update-ref", deleteOld],
      ["for-each-ref", undefined],
      ["update-ref", deleteOld],
      ["update-ref", updateMain + updateTopic],
      ["for-each-ref", undefined],
      ["update-ref", updateMain],
      ["update-ref", updateTopic],
    ]);
    expect(await readdir(f.objects)).toEqual(["aa"]);
  });

  it("recovers from a stale object path and a hard-link refusal, using the original bytes for the rename fallback", async () => {
    const f = await fixture();
    f.options.objectsDir = join(f.cwd, "no-longer-present");
    f.run.mockResolvedValueOnce(result("object store\n"));
    f.transfer(result(fastForward));
    f.run.mockResolvedValueOnce(result());
    vi.mocked(link).mockRejectedValueOnce(Object.assign(new Error("no links"), { code: "EXDEV" }));
    await expect(f.fetchPlan()).resolves.toEqual({ objectsDir: f.objects });
    expect(f.run.mock.calls[0][0]).toEqual(["rev-parse", "--git-path", "objects"]);
    expect(await readFile(join(f.objects, "aa", "loose"), "utf8")).toBe("downloaded");
    expect(f.run.mock.calls[2][1].input).toBe(updateMain);
    expect(await readdir(f.objects)).toEqual(["aa"]);
  });

  it("never sends ref updates when promotion fails and preserves the existing object store", async () => {
    const f = await fixture();
    await writeFile(join(f.objects, "aa"), "keep");
    f.transfer(result(fastForward));
    await expect(f.fetchPlan()).rejects.toMatchObject({
      code: "EEXIST",
      path: join(f.objects, "aa"),
    });
    expect(f.run).toHaveBeenCalledTimes(1);
    expect(f.beforePublishRefs).toHaveBeenCalledTimes(1);
    expect(await readdir(f.objects)).toEqual(["aa"]);
    expect(await readFile(join(f.objects, "aa"), "utf8")).toBe("keep");
  });

  it("releases a stage even when the version probe fails before the transfer starts", async () => {
    const f = await fixture();
    const failure = new Error("version unavailable");
    await expect(
      runQuarantinedGitFetch(f.options, {
        readGitVersion: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    expect(f.run).not.toHaveBeenCalled();
    expect(f.beforePublishRefs).not.toHaveBeenCalled();
    expect(await readdir(f.objects)).toEqual([]);
  });
});

describe("legacy Git transfer protocol", () => {
  it("promotes objects before the live fetch and does not carry quarantine variables into that call", async () => {
    const f = await fixture();
    f.transfer(result());
    f.beforePublishRefs.mockImplementationOnce(async () => {
      expect(existsSync(join(f.objects, "aa"))).toBe(false);
    });
    f.run.mockImplementationOnce(async () => {
      expect(await readFile(join(f.objects, "aa", "loose"), "utf8")).toBe("downloaded");
      return result();
    });
    expect(await f.fetchPlan(legacy)).toEqual({ objectsDir: f.objects });
    expect(f.beforePublishRefs).toHaveBeenCalledTimes(1);
    const stage = stagePath(f.run.mock.calls[0][1], f.objects);
    expect(f.run.mock.calls).toEqual([
      [
        [...quietFetch, "--dry-run", ...destination],
        {
          cwd: f.cwd,
          timeout: 1234,
          acceptExitCodes: [0, 1],
          maxStderrBytes: 64 * 1024 * 1024,
          envOverlay: {
            ...f.envOverlay,
            GIT_OBJECT_DIRECTORY: stage,
            GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(f.objects),
          },
        },
      ],
      [[...quietFetch, ...destination], { cwd: f.cwd, timeout: 1234, envOverlay: f.envOverlay }],
    ]);
    expect(await readdir(f.objects)).toEqual(["aa"]);
  });

  it("distinguishes a failed legacy transfer from a partial rejection when version detection is inconclusive", async () => {
    const f = await fixture();
    f.transfer(result("", { exitCode: 1, stderr: "connection lost" }));
    await expect(f.fetchPlan(null)).rejects.toThrow(
      "Git fetch failed (exit code: 1)\nconnection lost",
    );
    expect(f.run).toHaveBeenCalledTimes(1);
    expect(f.beforePublishRefs).not.toHaveBeenCalled();
    expect(await readdir(f.objects)).toEqual([]);
    f.transfer(
      result("", { exitCode: 1, stderr: "From fixture\n ! [rejected] topic -> origin/topic\n" }),
    );
    const rejected = new Error("live update refused");
    f.run.mockRejectedValueOnce(rejected);
    await expect(f.fetchPlan(null)).rejects.toBe(rejected);
    expect(f.beforePublishRefs).toHaveBeenCalledTimes(1);
    expect(f.run.mock.calls[2][0]).toEqual([...quietFetch, ...destination]);
    expect(await readdir(f.objects)).toEqual(["aa"]);
    expect(await readFile(join(f.objects, "aa", "loose"), "utf8")).toBe("downloaded");
  });
});

it("sweeps abandoned stages without deleting a concurrent download or probing other namespaces", async () => {
  const f = await fixture();
  const missingPid = process.pid + 101;
  const livePid = process.pid + 102;
  const protectedPid = process.pid + 103;
  const probe = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (signal !== 0) throw new Error("Only liveness probes allowed");
    if (pid === livePid) return true;
    throw Object.assign(new Error("fixture process"), {
      code: pid === protectedPid ? "EPERM" : "ESRCH",
    });
  });
  let started!: (stage: string) => void;
  let release!: () => void;
  const entered = new Promise<string>((resolve) => {
    started = resolve;
  });
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.run
    .mockImplementationOnce(async (_args, request) => {
      const stage = stagePath(request, f.objects);
      await writeFile(join(stage, "in-flight"), "active");
      started(stage);
      await paused;
      return result();
    })
    .mockResolvedValueOnce(result());
  const running = f.fetchPlan();
  const active = await entered;
  try {
    const parts = /^tmp_objdir-paseo-fetch-([0-9a-f]{8})-\d+-([0-9a-f]{8})-/.exec(basename(active));
    if (!parts) throw new Error("Missing stage ownership fields");
    const [, ns, instance] = parts;
    const altInstance = instance === "00000000" ? "11111111" : "00000000";
    const altNs = ns === "00000000" ? "11111111" : "00000000";
    const prefix = `tmp_objdir-paseo-fetch-${ns}`;
    const stale = [
      `${prefix}-${process.pid}-${altInstance}-oldPid`,
      `${prefix}-${missingPid}-${altInstance}-oldDir`,
      `${prefix}-${process.pid}-${instance}-orphan`,
    ];
    const keep = [
      `${prefix}-${livePid}-${altInstance}-active`,
      `${prefix}-${protectedPid}-${altInstance}-locked`,
      `tmp_objdir-paseo-fetch-${altNs}-${missingPid}-${altInstance}-others`,
      `${prefix}-unrelated`,
    ];
    for (const name of [...stale, ...keep]) {
      const path = join(f.objects, name);
      await mkdir(path);
      await utimes(path, new Date(0), new Date(0));
    }
    const recent = `${prefix}-${missingPid}-${altInstance}-recent`;
    await mkdir(join(f.objects, recent));
    await f.fetchPlan();
    expect(await readFile(join(active, "in-flight"), "utf8")).toBe("active");
    expect((await readdir(f.objects)).toSorted()).toEqual(
      [...keep, recent, basename(active)].toSorted(),
    );
    expect(probe.mock.calls.map(([pid, signal]) => `${pid}:${signal}`).toSorted()).toEqual(
      [missingPid, missingPid, livePid, protectedPid].map((pid) => `${pid}:0`).toSorted(),
    );
  } finally {
    release();
    await running;
  }
  expect(existsSync(active)).toBe(false);
  expect(f.beforePublishRefs).not.toHaveBeenCalled();
});
