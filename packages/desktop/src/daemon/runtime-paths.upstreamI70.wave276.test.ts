import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  existsSync: vi.fn(),
  assertPathExists: vi.fn(({ filePath }: { label: string; filePath: string }) => filePath),
  findPackageRootFromResolvedPath: vi.fn(() => ({ root: "/virtual/server" })),
  resolvePackagedAsarPath: vi.fn(() => "/virtual/app.asar"),
  sourceLoaderExecArgv: vi.fn((sourcePath: string) => ["--loader", sourcePath]),
  createRequire: vi.fn(() => ({ resolve: vi.fn(() => "/virtual/server/dist/index.js") })),
  createSharedNodeEntrypointInvocation: vi.fn((input: unknown) => input),
  app: { isPackaged: true },
}));

vi.mock("node:fs", () => ({ existsSync: mocks.existsSync }));
vi.mock("node:module", () => ({ createRequire: mocks.createRequire }));
vi.mock("electron", () => ({ app: mocks.app }));
vi.mock("@getpaseo/server/source-loader", () => ({
  sourceLoaderExecArgv: mocks.sourceLoaderExecArgv,
}));
vi.mock("./package-paths.js", () => ({
  assertPathExists: mocks.assertPathExists,
  findPackageRootFromResolvedPath: mocks.findPackageRootFromResolvedPath,
  resolvePackagedAsarPath: mocks.resolvePackagedAsarPath,
}));
vi.mock("./node-entrypoint-launcher.js", () => ({
  createNodeEntrypointInvocation: mocks.createSharedNodeEntrypointInvocation,
}));

const originalPlatform = process.platform;
const originalExecPath = process.execPath;
const originalResourcesPath = process.resourcesPath;

function setProcessRuntime(input: {
  platform: NodeJS.Platform;
  execPath: string;
  resourcesPath: string;
}): void {
  Object.defineProperty(process, "platform", { configurable: true, value: input.platform });
  Object.defineProperty(process, "execPath", { configurable: true, value: input.execPath });
  Object.defineProperty(process, "resourcesPath", {
    configurable: true,
    value: input.resourcesPath,
  });
}

let runtimePaths: typeof import("./runtime-paths.js");

beforeEach(async () => {
  vi.resetModules();
  mocks.existsSync.mockReset();
  mocks.assertPathExists.mockImplementation(
    ({ filePath }: { label: string; filePath: string }) => filePath,
  );
  mocks.findPackageRootFromResolvedPath.mockReturnValue({ root: "/virtual/server" });
  mocks.resolvePackagedAsarPath.mockReturnValue("/virtual/app.asar");
  mocks.sourceLoaderExecArgv.mockImplementation((sourcePath: string) => ["--loader", sourcePath]);
  mocks.createSharedNodeEntrypointInvocation.mockImplementation((input: unknown) => input);
  mocks.app.isPackaged = true;
  setProcessRuntime({
    platform: "darwin",
    execPath: "/Applications/Paseo.app/Contents/MacOS/Paseo",
    resourcesPath: "/Applications/Paseo.app/Contents/Resources",
  });
  runtimePaths = await import("./runtime-paths.js");
});

afterEach(() => {
  vi.restoreAllMocks();
  setProcessRuntime({
    platform: originalPlatform,
    execPath: originalExecPath,
    resourcesPath: originalResourcesPath,
  });
});

describe("runtime paths upstream behavior", () => {
  it("resolves packaged runner paths and the macOS helper executable without launching anything", () => {
    mocks.existsSync.mockReturnValue(true);

    expect(runtimePaths.resolvePackagedNodeEntrypointRunnerPath()).toBe(
      "/Applications/Paseo.app/Contents/Resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js",
    );
    expect(runtimePaths.resolveNodeExecPath()).toBe(
      "/Applications/Paseo.app/Contents/Frameworks/Paseo Helper (Plugin).app/Contents/MacOS/Paseo Helper (Plugin)",
    );
    expect(mocks.existsSync).toHaveBeenCalledWith(
      "/Applications/Paseo.app/Contents/Frameworks/Paseo Helper (Plugin).app/Contents/MacOS/Paseo Helper (Plugin)",
    );
  });

  it("falls back to the Electron executable when the helper is absent or the platform is not macOS", () => {
    mocks.existsSync.mockReturnValue(false);
    expect(runtimePaths.resolveNodeExecPath()).toBe("/Applications/Paseo.app/Contents/MacOS/Paseo");

    setProcessRuntime({
      platform: "linux",
      execPath: "/usr/bin/paseo",
      resourcesPath: "/usr/lib/paseo",
    });
    expect(runtimePaths.resolveNodeExecPath()).toBe("/usr/bin/paseo");
  });

  it("selects the packaged daemon entrypoint and builds the packaged node invocation", () => {
    mocks.existsSync.mockReturnValue(true);
    const entrypoint = runtimePaths.resolveDaemonRunnerEntrypoint();
    expect(entrypoint).toEqual({
      entryPath:
        "/virtual/app.asar/node_modules/@getpaseo/server/dist/scripts/supervisor-entrypoint.js",
      execArgv: [],
    });

    const invocation = runtimePaths.createNodeEntrypointInvocation({
      entrypoint,
      argvMode: "node-script",
      args: ["--managed"],
      baseEnv: { PASEO_TEST: "1" },
    });
    expect(invocation).toEqual({
      execPath:
        "/Applications/Paseo.app/Contents/Frameworks/Paseo Helper (Plugin).app/Contents/MacOS/Paseo Helper (Plugin)",
      isPackaged: true,
      packagedRunnerPath:
        "/Applications/Paseo.app/Contents/Resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js",
      entrypoint,
      argvMode: "node-script",
      args: ["--managed"],
      baseEnv: { PASEO_TEST: "1" },
    });
  });

  it("uses the development dist runner, then the source loader fallback when dist is absent", () => {
    mocks.app.isPackaged = false;
    mocks.existsSync.mockImplementation((filePath: string) =>
      filePath.endsWith("supervisor-entrypoint.js"),
    );
    expect(runtimePaths.resolveDaemonRunnerEntrypoint()).toEqual({
      entryPath: "/virtual/server/dist/scripts/supervisor-entrypoint.js",
      execArgv: [],
    });

    mocks.existsSync.mockReturnValue(false);
    expect(runtimePaths.resolveDaemonRunnerEntrypoint()).toEqual({
      entryPath: "/virtual/server/scripts/supervisor-entrypoint.ts",
      execArgv: ["--loader", "/virtual/server/scripts/supervisor-entrypoint.ts"],
    });
    expect(mocks.sourceLoaderExecArgv).toHaveBeenCalledWith(
      "/virtual/server/scripts/supervisor-entrypoint.ts",
    );
  });
});
