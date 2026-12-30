import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userData: "",
  loadExtension: vi.fn(async (extensionPath: string, options: { allowFileAccess: boolean }) => ({
    name: `loaded:${path.basename(extensionPath)}:${options.allowFileAccess}`,
  })),
}));

vi.mock("electron", () => ({
  app: { getPath: vi.fn(() => mocks.userData) },
  session: { defaultSession: { extensions: { loadExtension: mocks.loadExtension } } },
  net: { request: vi.fn() },
}));

let loadReactDevTools: typeof import("./react-devtools.js").loadReactDevTools;

beforeAll(async () => {
  ({ loadReactDevTools } = await import("./react-devtools.js"));
});

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
  mocks.loadExtension.mockClear();
});

async function createExtension(manifest: Record<string, unknown>): Promise<string> {
  const userData = await mkdtemp(path.join(os.tmpdir(), "paseo-react-devtools-lane-i-"));
  temporaryDirectories.push(userData);
  mocks.userData = userData;
  const extensionPath = path.join(userData, "extensions", "fmkadmapgofadopljbjfkapdkoienihi");
  await writeFile(
    path.join(await createDirectory(extensionPath), "manifest.json"),
    JSON.stringify(manifest),
  );
  return extensionPath;
}

async function createDirectory(directory: string): Promise<string> {
  const { mkdir } = await import("node:fs/promises");
  await mkdir(directory, { recursive: true });
  return directory;
}

describe("React DevTools lane I-h behavior", () => {
  it("patches a Manifest V3 extension with Electron-compatible static scripts", async () => {
    const extensionPath = await createExtension({ manifest_version: 3, version: "7.0.0" });

    await loadReactDevTools();

    const manifest = JSON.parse(await readFile(path.join(extensionPath, "manifest.json"), "utf8"));
    expect(manifest.content_scripts).toEqual([
      { matches: ["<all_urls>"], js: ["build/proxy.js"], run_at: "document_start" },
      {
        matches: ["<all_urls>"],
        js: ["build/installHook.js"],
        run_at: "document_start",
        world: "MAIN",
      },
      { matches: ["<all_urls>"], js: ["build/hookSettingsInjector.js"], run_at: "document_start" },
      { matches: ["<all_urls>"], js: ["build/fileFetcher.js"], run_at: "document_end" },
    ]);
    expect(mocks.loadExtension).toHaveBeenCalledExactlyOnceWith(extensionPath, {
      allowFileAccess: true,
    });
  });

  it("preserves an already compatible manifest while loading the extension", async () => {
    const extensionPath = await createExtension({
      manifest_version: 3,
      version: "7.0.0",
      content_scripts: [
        { matches: ["<all_urls>"], js: ["build/installHook.js"], run_at: "document_start" },
      ],
    });
    const before = await readFile(path.join(extensionPath, "manifest.json"), "utf8");

    await loadReactDevTools();

    expect(await readFile(path.join(extensionPath, "manifest.json"), "utf8")).toBe(before);
    expect(mocks.loadExtension).toHaveBeenCalledExactlyOnceWith(extensionPath, {
      allowFileAccess: true,
    });
  });
});
