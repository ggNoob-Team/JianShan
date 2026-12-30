import type { PaseoInternalLinkTarget } from "@getpaseo/protocol/internal-link";
import { expect, test, vi } from "vitest";

vi.mock("expo-linking", () => ({ openURL: vi.fn(async () => undefined) }));
vi.mock("@/constants/platform", () => ({ isWeb: false, isNative: true }));
vi.mock("@/desktop/host", () => ({ getDesktopHost: () => null }));
vi.mock("@/external-protocol", () => ({
  authorizeMobileExternalProtocol: vi.fn(async () => false),
}));
vi.mock("@/navigation/open-internal-link", () => ({ openInternalLink: vi.fn() }));
vi.mock("@/data/query-client", () => ({ queryClient: { getQueryData: () => undefined } }));
vi.mock("@/hooks/use-settings/storage", () => ({
  APP_SETTINGS_QUERY_KEY: ["settings"],
  DEFAULT_CLIENT_SETTINGS: { linkOpenBehavior: "system" },
  normalizeAppSettings: (value: unknown) => value,
}));
vi.mock("@/workspace-tabs/url-opener", () => ({ openUrlInWorkspaceTab: () => false }));

import { createLinkOpener } from "./open-external-url";

test("routes a supported web URL to the workspace opener once and skips the native boundary", async () => {
  const openWebInWorkspace = vi.fn(() => true);
  const openNativeUrl = vi.fn(async () => undefined);
  const openBrowserWindow = vi.fn();
  const opener = createLinkOpener({
    isWeb: true,
    getDesktopOpenUrl: () => undefined,
    openBrowserWindow,
    openNativeUrl,
    authorizeMobileExternalProtocol: vi.fn(async () => false),
    openInternalLink: vi.fn<(target: PaseoInternalLinkTarget) => void>(),
    openWebInWorkspace,
  });

  await opener("https://example.com/docs");
  expect(openWebInWorkspace).toHaveBeenCalledExactlyOnceWith("https://example.com/docs");
  expect(openBrowserWindow).not.toHaveBeenCalled();
  expect(openNativeUrl).not.toHaveBeenCalled();
});

test("rejects unsupported schemes without invoking any external boundary", async () => {
  const openNativeUrl = vi.fn(async () => undefined);
  const authorize = vi.fn(async () => true);
  const opener = createLinkOpener({
    isWeb: false,
    getDesktopOpenUrl: () => undefined,
    openBrowserWindow: vi.fn(),
    openNativeUrl,
    authorizeMobileExternalProtocol: authorize,
    openInternalLink: vi.fn<(target: PaseoInternalLinkTarget) => void>(),
  });

  await expect(opener("javascript:alert(1)")).resolves.toBeUndefined();
  expect(authorize).not.toHaveBeenCalled();
  expect(openNativeUrl).not.toHaveBeenCalled();
});

test("surfaces a native opener error and recovers on the next independent call", async () => {
  const openNativeUrl = vi
    .fn<(url: string) => Promise<unknown>>()
    .mockRejectedValueOnce(new Error("no handler"))
    .mockResolvedValueOnce(undefined);
  const opener = createLinkOpener({
    isWeb: false,
    getDesktopOpenUrl: () => undefined,
    openBrowserWindow: vi.fn(),
    openNativeUrl,
    authorizeMobileExternalProtocol: vi.fn(async () => true),
    openInternalLink: vi.fn<(target: PaseoInternalLinkTarget) => void>(),
  });

  await expect(opener("mailto:user@example.com")).rejects.toThrow("no handler");
  await expect(opener("mailto:user@example.com")).resolves.toBeUndefined();
  expect(openNativeUrl).toHaveBeenCalledTimes(2);
});
