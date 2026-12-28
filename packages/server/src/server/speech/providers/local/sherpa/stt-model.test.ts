import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import { LOCAL_STT_MODEL_IDS, getLocalSttEngine, getSherpaOnnxModelSpec } from "./model-catalog.js";
import { SherpaOfflineRecognizerEngine } from "./sherpa-offline-recognizer.js";

function modelPaths(value: unknown): string[] {
  if (typeof value === "string" && value.startsWith("models/")) return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(modelPaths);
  return [];
}

describe("Sherpa STT model catalog", () => {
  it.each(LOCAL_STT_MODEL_IDS)("validates and loads the catalog files for %s", (modelId) => {
    const spec = getSherpaOnnxModelSpec(modelId);
    const checked: string[] = [];
    const OfflineRecognizer = vi.fn<new (options: unknown) => object>();
    const recognizer = new SherpaOfflineRecognizerEngine(
      {
        modelDir: "models",
        engine: getLocalSttEngine(modelId),
        fileExists: (file) => {
          checked.push(file);
          return true;
        },
        loadNative: () => ({ OfflineRecognizer }),
      },
      pino({ level: "silent" }),
    );
    const expected = spec.requiredFiles.map((file) => `models/${file}`).sort();
    expect(checked.sort()).toEqual(expected);
    expect(OfflineRecognizer).toHaveBeenCalledOnce();
    expect(modelPaths(OfflineRecognizer.mock.calls).sort()).toEqual(expected);
    recognizer.free();
  });
});
