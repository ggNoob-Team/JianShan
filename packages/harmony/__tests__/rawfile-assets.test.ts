import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

interface RawFileResources {
  getRawFileContentSync(path: string): Uint8Array;
}

async function loadRawFileAssets() {
  const sourcePath = fileURLToPath(
    new URL("../entry/src/main/ets/web/rawfile-assets.ets", import.meta.url),
  );
  const source = await readFile(sourcePath, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: sourcePath,
  }).outputText;
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(output).toString("base64")}`;
  return import(moduleUrl);
}

describe("Harmony rawfile asset bridge", () => {
  it("maps the paseo origin and common asset extensions", async () => {
    const assets = await loadRawFileAssets();

    expect(assets.PASEO_SCHEME).toBe("paseo");
    expect(assets.PASEO_ORIGIN).toBe("paseo://app");
    expect(assets.ENTRY_PATH).toBe("index.html");
    expect(assets.ENTRY_URL).toBe("paseo://app/");
    expect(assets.mimeTypeFor("index.HTML")).toBe("text/html");
    expect(assets.mimeTypeFor("bundle.js")).toBe("text/javascript");
    expect(assets.mimeTypeFor("font.woff2")).toBe("font/woff2");
    expect(assets.mimeTypeFor("unknown.bin")).toBe("application/octet-stream");
    expect(assets.mimeTypeFor("README")).toBe("application/octet-stream");
  });

  it("resolves only paseo app URLs and decodes their rawfile path", async () => {
    const assets = await loadRawFileAssets();

    expect(assets.rawFilePathForUrl("paseo://app/")).toBe("index.html");
    expect(assets.rawFilePathForUrl("paseo://app/_expo/static/app%20bundle.js?cache=1")).toBe(
      "_expo/static/app bundle.js",
    );
    expect(assets.rawFilePathForUrl("paseo://app/assets/icon.svg#fragment")).toBe(
      "assets/icon.svg",
    );
    expect(assets.rawFilePathForUrl("https://paseo.sh/assets/icon.svg")).toBeNull();
    expect(assets.rawFilePathForUrl("paseo://other/assets/icon.svg")).toBeNull();
    expect(assets.rawFilePathForUrl("paseo://app/%E0%A4%A")).toBe("%E0%A4%A");
  });

  it("returns a standalone rawfile buffer and converts missing files into null", async () => {
    const bytes = Uint8Array.from([0, 1, 2, 255]);
    const resources: RawFileResources = {
      getRawFileContentSync(path) {
        if (path !== "assets/audio.wav") {
          throw new Error("missing rawfile");
        }
        return bytes;
      },
    };
    const assets = await loadRawFileAssets();
    const result = assets.readRawFile(resources, "assets/audio.wav");
    if (result === null) {
      throw new Error("Expected the existing rawfile to produce a buffer");
    }

    expect(new Uint8Array(result)).toEqual(bytes);
    expect(assets.readRawFile(resources, "missing.js")).toBeNull();
  });
});
