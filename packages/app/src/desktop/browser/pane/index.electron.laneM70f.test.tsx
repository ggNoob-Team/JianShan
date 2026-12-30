// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { ActionRegistryProvider } from "@/actions";
import { createActionRegistry, createActionScopeStore } from "@/actions";
import type { ToastApi } from "@/components/toast-host";

vi.mock("../profiles", () => ({
  DEFAULT_BROWSER_PROFILE_SLUG: "default",
  useBrowserProfileCatalog: () => ({
    data: [],
    isPending: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: async () => ({}),
  }),
}));
vi.mock("./profile-selector.electron", () => ({ ProfileSelector: () => null }));
vi.mock("../proxy", () => ({
  useHostBrowserProxy: () => ({
    kind: "ready",
    partition: "persist:paseo-browser",
    isRemoteHost: false,
    effectiveRoutingMode: "local",
    hostLabel: "Local",
    proxyStatus: null,
  }),
}));

vi.mock("lucide-react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lucide-react-native")>();
  const MissingIcon = () => null;
  return {
    ...actual,
    Camera: MissingIcon,
    Maximize: MissingIcon,
    Tablet: MissingIcon,
  };
});
import {
  clearResidentBrowserWebviewsForTests,
  getResidentBrowserWebview,
} from "../resident-webviews";
import { useBrowserStore } from "../store";
import { createBrowserRecord } from "../store/state";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { BrowserPane } from "./index.electron";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const actionScopes = createActionScopeStore();
const actionRegistry = createActionRegistry({ scopes: actionScopes });

const toastApi: ToastApi = {
  show() {
    return () => {};
  },
  copied() {},
  error() {},
};

async function renderPane(root: Root, children: ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <ActionRegistryProvider actions={actionRegistry} scopes={actionScopes}>
          <ToastApiProvider api={toastApi}>{children}</ToastApiProvider>
        </ActionRegistryProvider>
      </QueryClientProvider>,
    );
  });
  await Promise.resolve();
  await Promise.resolve();
}

function browserPane() {
  return (
    <BrowserPane
      browserId="browser-lane"
      serverId="server-lane"
      workspaceId="workspace-lane"
      cwd="/workspace/lane"
      isInteractive
    />
  );
}

function dispatchWebviewEvent(
  webview: HTMLElement,
  type: string,
  fields: Record<string, unknown> = {},
) {
  const event = new Event(type);
  for (const [key, value] of Object.entries(fields)) {
    Object.defineProperty(event, key, { configurable: true, value });
  }
  webview.dispatchEvent(event);
}

describe("Electron browser pane lifecycle", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    clearResidentBrowserWebviewsForTests();
    const browser = createBrowserRecord({
      browserId: "browser-lane",
      initialUrl: "https://example.test/start",
      now: 1,
    });
    browser.viewport = { mode: "fixed", width: 375, height: 667 };
    useBrowserStore.setState({ browsersById: { "browser-lane": browser } });
    window.paseoDesktop = {
      browser: {
        profilePartition: "persist:paseo-browser",
        registerAttachedBrowser: async () => {},
        focus: async () => true,
      },
    };
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    window.paseoDesktop = undefined;
    useBrowserStore.setState({ browsersById: {} });
    clearResidentBrowserWebviewsForTests();
  });

  it("mounts a resident webview and mirrors load, title, favicon, and failure events", async () => {
    await renderPane(root, browserPane());
    const webview = getResidentBrowserWebview("browser-lane");
    if (!webview) throw new Error("Expected Electron browser webview");

    expect(webview.getAttribute("data-paseo-browser-id")).toBe("browser-lane");
    expect(webview.getAttribute("partition")).toBe("persist:paseo-browser");
    expect(webview.isConnected).toBe(true);

    act(() => {
      dispatchWebviewEvent(webview, "did-start-loading");
    });
    expect(useBrowserStore.getState().browsersById["browser-lane"]).toMatchObject({
      isLoading: true,
      lastError: null,
    });

    act(() => {
      dispatchWebviewEvent(webview, "page-title-updated", { title: "Example page" });
      dispatchWebviewEvent(webview, "page-favicon-updated", {
        favicons: ["https://example.test/favicon.ico"],
      });
      dispatchWebviewEvent(webview, "did-stop-loading");
    });
    expect(useBrowserStore.getState().browsersById["browser-lane"]).toMatchObject({
      isLoading: false,
      title: "Example page",
      faviconUrl: "https://example.test/favicon.ico",
    });

    act(() => {
      dispatchWebviewEvent(webview, "did-fail-load", {
        errorCode: -2,
        errorDescription: "Network unreachable",
        isMainFrame: true,
        validatedURL: "https://example.test/start",
      });
    });
    expect(useBrowserStore.getState().browsersById["browser-lane"]).toMatchObject({
      isLoading: false,
      lastError: "Network unreachable: https://example.test/start",
    });
    expect(container.textContent).toContain("Network unreachable: https://example.test/start");
  });

  it("ignores aborted and subframe failures while retaining the current browser state", async () => {
    await renderPane(root, browserPane());
    const webview = getResidentBrowserWebview("browser-lane");
    if (!webview) throw new Error("Expected Electron browser webview");

    act(() => {
      dispatchWebviewEvent(webview, "did-fail-load", {
        errorCode: -3,
        errorDescription: "aborted",
        isMainFrame: true,
        validatedURL: "https://example.test/start",
      });
      dispatchWebviewEvent(webview, "did-fail-load", {
        errorCode: -2,
        errorDescription: "subframe failed",
        isMainFrame: false,
        validatedURL: "https://example.test/frame",
      });
    });

    expect(useBrowserStore.getState().browsersById["browser-lane"]).toMatchObject({
      isLoading: false,
      lastError: null,
    });
    expect(container.textContent).not.toContain("subframe failed");
  });

  it("parks the guest webview while the retained panel is offscreen and presents it again when active", async () => {
    await renderPane(root, <RetainedPanelActivity active>{browserPane()}</RetainedPanelActivity>);
    const webview = getResidentBrowserWebview("browser-lane");
    if (!webview) throw new Error("Expected Electron browser webview");
    const parkedSurface = webview.parentElement;
    await renderPane(
      root,
      <RetainedPanelActivity active={false}>{browserPane()}</RetainedPanelActivity>,
    );

    expect(parkedSurface?.getAttribute("aria-hidden")).toBe("true");
    expect(webview.style.width).toBe("375px");
    expect(webview.style.height).toBe("667px");

    await renderPane(root, <RetainedPanelActivity active>{browserPane()}</RetainedPanelActivity>);

    expect(webview.parentElement).toBe(parkedSurface);
    expect(parkedSurface?.getAttribute("aria-hidden")).toBe("false");
    expect(webview.style.display).toBe("flex");
  });

  it("releases the resident webview on unmount so a later pane can reuse it", async () => {
    await renderPane(root, browserPane());
    const webview = getResidentBrowserWebview("browser-lane");
    if (!webview) throw new Error("Expected Electron browser webview");

    act(() => root.unmount());

    expect(webview.isConnected).toBe(true);
    expect(getResidentBrowserWebview("browser-lane")).toBe(webview);
    expect(webview.parentElement?.getAttribute("data-paseo-browser-surface")).toBe("browser-lane");
    root = createRoot(container);
  });
});
