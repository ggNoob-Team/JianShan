import { describe, expect, it, vi } from "vitest";

const nativeBoundary = vi.hoisted(() => {
  const nativeModule = { marker: "ExpoTwoWayAudio-native-module" };
  return {
    nativeModule,
    requireNativeModule: vi.fn(() => nativeModule),
  };
});

vi.mock("expo-modules-core", () => ({
  requireNativeModule: nativeBoundary.requireNativeModule,
}));

import ExpoTwoWayAudioModule from "../src/ExpoTwoWayAudioModule";

describe("two-way audio native bridge", () => {
  it("resolves the named native module once and exports that same boundary object", () => {
    expect(nativeBoundary.requireNativeModule).toHaveBeenCalledWith("ExpoTwoWayAudio");
    expect(nativeBoundary.requireNativeModule).toHaveBeenCalledTimes(1);
    expect(ExpoTwoWayAudioModule).toBe(nativeBoundary.nativeModule);
  });
});
