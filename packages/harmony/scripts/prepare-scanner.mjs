import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const harmony = fileURLToPath(new URL("../", import.meta.url));
// Use the local reader and matching WASM; the default loader fetches a CDN.
export async function prepareScanner() {
  const output = path.join(harmony, "build/scanner");
  const wasm = require.resolve("zxing-wasm/reader/zxing_reader.wasm");
  const reader = path.resolve(path.dirname(wasm), "../iife/reader/index.js");
  await mkdir(output, { recursive: true });
  await copyFile(reader, path.join(output, "zxing-reader.js"));
  await copyFile(wasm, path.join(output, "zxing_reader.wasm"));
}
