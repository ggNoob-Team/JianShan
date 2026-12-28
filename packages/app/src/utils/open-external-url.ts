import * as Linking from "expo-linking";
import type { PaseoInternalLinkTarget } from "@getpaseo/protocol/internal-link";
import { classifyLink } from "@getpaseo/protocol/link-classification";
import { isWeb } from "@/constants/platform";
import { getDesktopHost } from "@/desktop/host";
import { authorizeMobileExternalProtocol } from "@/external-protocol";
import { openInternalLink } from "@/navigation/open-internal-link";
import { queryClient } from "@/data/query-client";
import {
  APP_SETTINGS_QUERY_KEY,
  DEFAULT_CLIENT_SETTINGS,
  normalizeAppSettings,
} from "@/hooks/use-settings/storage";
import { openUrlInWorkspaceTab } from "@/workspace-tabs/url-opener";

export interface LinkOpenerDeps {
  isWeb: boolean;
  getDesktopOpenUrl: () => ((url: string) => Promise<void>) | undefined;
  openBrowserWindow: (url: string) => void;
  openNativeUrl: (url: string) => Promise<unknown>;
  authorizeMobileExternalProtocol: (url: string) => Promise<boolean>;
  openInternalLink: (target: PaseoInternalLinkTarget) => void;
  openWebInWorkspace?: (url: string) => boolean;
}

const DEFAULT_DEPS: LinkOpenerDeps = {
  isWeb,
  getDesktopOpenUrl: () => getDesktopHost()?.opener?.openUrl,
  openBrowserWindow: (url) => {
    window.open(url, "_blank", "noopener,noreferrer");
  },
  openNativeUrl: (url) => Linking.openURL(url),
  authorizeMobileExternalProtocol,
  openInternalLink,
};

export function createLinkOpener(deps: LinkOpenerDeps): (url: string) => Promise<void> {
  return async function openLink(url: string): Promise<void> {
    const classified = classifyLink(url);
    if (classified.kind === "block") {
      return;
    }

    if (classified.kind === "internal") {
      deps.openInternalLink(classified.target);
      return;
    }

    if (classified.kind === "web" && deps.openWebInWorkspace?.(classified.url)) return;

    if (deps.isWeb) {
      const opener = deps.getDesktopOpenUrl();
      if (typeof opener === "function") {
        await opener(classified.url);
        return;
      }

      deps.openBrowserWindow(classified.url);
      return;
    }

    if (classified.kind === "external-protocol") {
      const allowed = await deps.authorizeMobileExternalProtocol(classified.url);
      if (!allowed) {
        return;
      }
    }

    await deps.openNativeUrl(classified.url);
  };
}

const openLink = createLinkOpener(DEFAULT_DEPS);
export const openExternalUrl = createLinkOpener({
  ...DEFAULT_DEPS,
  openWebInWorkspace: (url) => getLinkOpenBehavior() === "webview" && openUrlInWorkspaceTab(url),
});

/** Opens web links outside the current workspace regardless of the tab preference. */
export async function openInSystemBrowser(url: string): Promise<void> {
  if (classifyLink(url).kind === "web") await openLink(url);
}

function getLinkOpenBehavior() {
  const stored = queryClient.getQueryData(APP_SETTINGS_QUERY_KEY);
  if (stored === undefined) {
    return DEFAULT_CLIENT_SETTINGS.linkOpenBehavior;
  }
  return normalizeAppSettings(stored).linkOpenBehavior;
}
