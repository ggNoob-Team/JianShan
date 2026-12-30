import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createTempDir, removeTempDir } from "../../../packages/server/src/test-utils/temp-dir.js";

interface GitRequest {
  cwd: string;
  args: string[];
  input: string;
}

const fakeGit = vi.hoisted(() => {
  const requests: GitRequest[] = [];
  let handler: (request: GitRequest) => string = () => "";
  return {
    requests,
    setHandler(next: (request: GitRequest) => string) {
      handler = next;
    },
    run(request: GitRequest): string {
      requests.push(request);
      return handler(request);
    },
  };
});

vi.mock("node:child_process", () => {
  const execFile = Object.assign(() => undefined, {
    [promisify.custom]: (
      _file: string,
      args: string[],
      options: { cwd?: string },
    ): Promise<{ stdout: string; stderr: string }> & {
      child: { stdin: { end(input?: string): void } };
    } => {
      let input = "";
      let settled = false;
      let resolveInput!: (value: string) => void;
      const inputReady = new Promise<string>((resolve) => {
        resolveInput = resolve;
      });
      const result = inputReady.then((requestInput) => {
        settled = true;
        return {
          stdout: fakeGit.run({ cwd: options.cwd ?? "", args, input: requestInput }),
          stderr: "",
        };
      }) as Promise<{ stdout: string; stderr: string }> & {
        child: { stdin: { end(input?: string): void } };
      };
      result.child = {
        stdin: {
          end(nextInput = "") {
            input = nextInput;
            if (!settled) resolveInput(input);
          },
        },
      };
      queueMicrotask(() => {
        if (!settled) resolveInput(input);
      });
      return result;
    },
  });
  return { execFile };
});

const { copyWorktreeIncludes } = await import("./copy.js");

let root: string;

function normalize(value: string): string {
  return value.replaceAll(path.sep, "/");
}

function relativeFiles(cwd: string): string[] {
  const result: string[] = [];
  const visit = (current: string): void => {
    for (const entry of readdirSync(current).sort()) {
      if (entry === ".git") continue;
      const absolute = path.join(current, entry);
      const relative = normalize(path.relative(cwd, absolute));
      if (statSync(absolute).isDirectory()) {
        visit(absolute);
      } else {
        result.push(relative);
      }
    }
  };
  visit(cwd);
  return result;
}

function patternsFor(cwd: string, args: string[]): string[] {
  const config = args.find((arg) => arg.startsWith("core.excludesFile="));
  const file = config ? config.slice("core.excludesFile=".length) : path.join(cwd, ".gitignore");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#") && !line.startsWith("!"));
}

function globRegex(pattern: string): RegExp {
  const rooted = pattern.startsWith("/");
  const clean = pattern.replace(/^\/+/, "").replace(/\/$/, "");
  let regex = "";
  for (let index = 0; index < clean.length; index += 1) {
    const character = clean[index]!;
    if (character === "*") {
      if (clean[index + 1] === "*") {
        regex += ".*";
        index += 1;
      } else {
        regex += "[^/]*";
      }
    } else if (character === "?") {
      regex += "[^/]";
    } else {
      regex += /[|\\{}()[\]^$+?.]/.test(character) ? `\\${character}` : character;
    }
  }
  return new RegExp(rooted ? `^${regex}$` : `(?:^|/)${regex}$`);
}

function matchesPattern(file: string, pattern: string): boolean {
  const directoryPattern = pattern.endsWith("/");
  const normalized = normalize(file).replace(/\/$/, "");
  const matcher = globRegex(pattern);
  return (
    matcher.test(normalized) ||
    (directoryPattern && normalized.startsWith(`${pattern.slice(0, -1)}/`))
  );
}

function isIgnored(cwd: string, args: string[], file: string): boolean {
  return patternsFor(cwd, args).some((pattern) => matchesPattern(file, pattern));
}

function fakeGitOutput(request: GitRequest): string {
  const commandIndex = request.args.indexOf("ls-files");
  let command: "ls-files" | "check-ignore" | "config" | "init";
  if (commandIndex >= 0) {
    command = "ls-files";
  } else if (request.args.includes("check-ignore")) {
    command = "check-ignore";
  } else if (request.args.includes("config")) {
    command = "config";
  } else {
    command = "init";
  }
  if (command === "init" || command === "config") return "";
  if (command === "check-ignore") {
    return request.input
      .split("\0")
      .filter(Boolean)
      .map((value) => value.replace(/^\.\//, ""))
      .filter((file) => isIgnored(request.cwd, request.args, file))
      .map((file) => `./${file}\0`)
      .join("");
  }

  const allFiles = relativeFiles(request.cwd);
  const ignored = allFiles.filter((file) => isIgnored(request.cwd, request.args, file));
  const directories = new Set<string>();
  for (const file of ignored) {
    const parts = file.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      const directory = parts.slice(0, index).join("/");
      if (isIgnored(request.cwd, request.args, `${directory}/`)) directories.add(`${directory}/`);
    }
  }
  const visibleIgnored = ignored.filter(
    (file) => ![...directories].some((directory) => file.startsWith(directory)),
  );
  if (request.args.includes("--exclude-from=.worktreeinclude")) {
    const pathspecs = request.args
      .slice(request.args.indexOf("--") + 1)
      .map((value) => value.replace(/^:\([^)]*\)/, ""));
    return allFiles
      .filter((file) => ignored.includes(file))
      .filter((file) => pathspecs.some((spec) => file.startsWith(spec)))
      .map((file) => `${file}\0`)
      .join("");
  }
  return [...directories, ...visibleIgnored]
    .sort()
    .map((file) => `${file}\0`)
    .join("");
}

function installFakeGit(): void {
  fakeGit.requests.length = 0;
  fakeGit.setHandler(fakeGitOutput);
}

async function writeFiles(base: string, files: Record<string, string>): Promise<void> {
  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(base, file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
}

beforeEach(async () => {
  root = await createTempDir("worktree-include-upstream-ap70-", { cleanup: "manual" });
  installFakeGit();
});

afterEach(async () => {
  await removeTempDir(root);
});

describe("copyWorktreeIncludes upstream AP70", () => {
  test("copies only root-scoped included files and keeps neighboring directories isolated", async () => {
    const source = path.join(root, "source");
    const worktree = path.join(root, "worktree");
    await mkdir(path.join(source, ".git"), { recursive: true });
    await mkdir(path.join(worktree, ".git"), { recursive: true });
    await writeFiles(source, {
      ".gitignore": ".env\nconfig/*.local.json\n",
      ".worktreeinclude": "/.env\n/config/*.local.json\n",
      ".env": "ROOT=source\n",
      "config/app.local.json": "CONFIG=source\n",
      "config/readme.md": "not included\n",
      "nested/.env": "NESTED=must-not-copy\n",
    });
    await writeFiles(worktree, { ".gitignore": ".env\nconfig/*.local.json\n" });

    const result = await copyWorktreeIncludes(worktree, source);

    expect(result).toEqual({
      kind: "copied",
      copied: [".env", "config/app.local.json"],
      skipped: [],
    });
    expect(await readFile(path.join(worktree, ".env"), "utf8")).toBe("ROOT=source\n");
    expect(await readFile(path.join(worktree, "config/app.local.json"), "utf8")).toBe(
      "CONFIG=source\n",
    );
    expect(existsSync(path.join(worktree, "nested/.env"))).toBe(false);
    expect(existsSync(path.join(worktree, "config/readme.md"))).toBe(false);
  });

  test("skips files already copied on a repeated invocation without overwriting them", async () => {
    const source = path.join(root, "source");
    const worktree = path.join(root, "worktree");
    await mkdir(path.join(source, ".git"), { recursive: true });
    await mkdir(path.join(worktree, ".git"), { recursive: true });
    await writeFiles(source, {
      ".gitignore": ".env\n",
      ".worktreeinclude": ".env\n",
      ".env": "SOURCE=1\n",
    });
    await writeFiles(worktree, { ".gitignore": ".env\n" });

    const first = await copyWorktreeIncludes(worktree, source);
    await writeFile(path.join(worktree, ".env"), "DESTINATION=kept\n");
    const second = await copyWorktreeIncludes(worktree, source);

    expect(first).toEqual({ kind: "copied", copied: [".env"], skipped: [] });
    expect(second).toEqual({ kind: "copied", copied: [], skipped: [".env"] });
    expect(await readFile(path.join(worktree, ".env"), "utf8")).toBe("DESTINATION=kept\n");
  });

  test("recovers after a destination boundary failure and copies the remaining file", async () => {
    const source = path.join(root, "source");
    const worktree = path.join(root, "worktree");
    await mkdir(path.join(source, ".git"), { recursive: true });
    await mkdir(path.join(worktree, ".git"), { recursive: true });
    await writeFiles(source, {
      ".gitignore": ".env\nconfig/*.local.json\n",
      ".worktreeinclude": ".env\nconfig/*.local.json\n",
      ".env": "ROOT=source\n",
      "config/app.local.json": "CONFIG=source\n",
    });
    await writeFiles(worktree, { ".gitignore": ".env\nconfig/*.local.json\n" });
    await writeFile(path.join(worktree, "config"), "blocking file\n");

    await expect(copyWorktreeIncludes(worktree, source)).rejects.toThrow(
      'destination path component "config" is not a directory',
    );
    expect(await readFile(path.join(worktree, ".env"), "utf8")).toBe("ROOT=source\n");

    await rm(path.join(worktree, "config"));
    const recovered = await copyWorktreeIncludes(worktree, source);

    expect(recovered).toEqual({
      kind: "copied",
      copied: ["config/app.local.json"],
      skipped: [".env"],
    });
    expect(await readFile(path.join(worktree, "config/app.local.json"), "utf8")).toBe(
      "CONFIG=source\n",
    );
  });

  test("returns no-include-file without touching the destination", async () => {
    const source = path.join(root, "source");
    const worktree = path.join(root, "worktree");
    await mkdir(path.join(source, ".git"), { recursive: true });
    await mkdir(path.join(worktree, ".git"), { recursive: true });
    await writeFiles(source, { ".gitignore": ".env\n", ".env": "SECRET=source\n" });
    await writeFiles(worktree, { ".gitignore": ".env\n" });

    await expect(copyWorktreeIncludes(worktree, source)).resolves.toEqual({
      kind: "no-include-file",
    });
    expect(existsSync(path.join(worktree, ".env"))).toBe(false);
    expect(fakeGit.requests).toEqual([]);
  });
});
