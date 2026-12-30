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
  isNamedBrowserProfileSlug: (slug: string) =>
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug !== "default",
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
const proxy = vi.hoisted(() => ({ mode: "ready", retryCount: 0 }));
vi.mock("../proxy", () => ({
  useHostBrowserProxy: ({ profileSlug }: { profileSlug: string }) =>
    proxy.mode === "ready"
      ? {
          kind: "ready",
          partition:
            profileSlug === "work-profile" ? "persist:paseo-profile-work" : "persist:paseo-browser",
          isRemoteHost: false,
          effectiveRoutingMode: "local",
          hostLabel: "Local",
          proxyStatus: null,
        }
      : {
          kind: "proxy_error",
          isRemoteHost: true,
          effectiveRoutingMode: "host",
          hostLabel: "Remote",
          message: "Tunnel failed",
          retry: () => {
            proxy.retryCount += 1;
          },
        },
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

describe("Electron BrowserPane upstream behavior", () => {
  let container: HTMLDivElement;
  let root: Root;
  let browser: ReturnType<typeof createBrowserRecord>;

  beforeEach(() => {
    clearResidentBrowserWebviewsForTests();
    proxy.mode = "ready";
    proxy.retryCount = 0;
    browser = createBrowserRecord({
      browserId: "browser-upstream",
      initialUrl: "https://example.test/start",
      now: 1,
    });
    browser.viewport = { mode: "fixed", width: 375, height: 667 };
    act(() => {
      useBrowserStore.setState({ browsersById: { "browser-upstream": browser } });
    });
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
    act(() => {
      useBrowserStore.setState({ browsersById: {} });
    });
    clearResidentBrowserWebviewsForTests();
  });

  it("reacquires the webview when the selected browser profile partition changes", async () => {
    await renderPane(
      root,
      <BrowserPane
        browserId="browser-upstream"
        serverId="server-upstream"
        workspaceId="workspace-upstream"
        cwd="/workspace/upstream"
        isInteractive
      />,
    );
    const first = getResidentBrowserWebview("browser-upstream");
    if (!first) throw new Error("Expected first profile webview");
    expect(first.getAttribute("partition")).toBe("persist:paseo-browser");

    proxy.mode = "ready";
    act(() => {
      useBrowserStore.setState({
        browsersById: { "browser-upstream": { ...browser, profileSlug: "work-profile" } },
      });
    });
    await renderPane(
      root,
      <BrowserPane
        browserId="browser-upstream"
        serverId="server-upstream"
        workspaceId="workspace-upstream"
        cwd="/workspace/upstream"
        isInteractive
      />,
    );

    const second = getResidentBrowserWebview("browser-upstream");
    if (!second) throw new Error("Expected replacement profile webview");
    expect(second).not.toBe(first);
    expect(second.getAttribute("partition")).toBe("persist:paseo-profile-work");
    expect(first.isConnected).toBe(false);
  });

  it("forwards browser refresh keyboard input to the guest webview", async () => {
    await renderPane(
      root,
      <BrowserPane
        browserId="browser-upstream"
        serverId="server-upstream"
        workspaceId="workspace-upstream"
        cwd="/workspace/upstream"
        isInteractive
      />,
    );
    const webview = getResidentBrowserWebview("browser-upstream");
    if (!webview) throw new Error("Expected browser webview");
    let reloads = 0;
    Object.defineProperty(webview, "reload", {
      value: () => {
        reloads += 1;
      },
    });

    const event = new KeyboardEvent("keydown", {
      key: "r",
      code: "KeyR",
      ctrlKey: true,
      bubbles: true,
    });
    window.dispatchEvent(event);

    expect(reloads).toBe(1);
    expect(event.defaultPrevented).toBe(false);
  });

  it("shows proxy errors and invokes the retry recovery action", async () => {
    proxy.mode = "proxy_error";
    proxy.retryCount = 0;
    await renderPane(
      root,
      <BrowserPane
        browserId="browser-upstream"
        serverId="server-upstream"
        workspaceId="workspace-upstream"
        cwd="/workspace/upstream"
        isInteractive
      />,
    );

    expect(container.textContent).toContain("Tunnel failed");
    const retry = container.querySelector('[data-testid="browser-proxy-retry"]');
    if (!(retry instanceof HTMLButtonElement)) throw new Error("Expected proxy retry button");
    act(() => {
      retry.click();
    });
    expect(proxy.retryCount).toBe(1);
    expect(getResidentBrowserWebview("browser-upstream")).toBeNull();
  });

  it("clears a guest load error after a successful navigation event", async () => {
    await renderPane(
      root,
      <BrowserPane
        browserId="browser-upstream"
        serverId="server-upstream"
        workspaceId="workspace-upstream"
        cwd="/workspace/upstream"
        isInteractive
      />,
    );
    const webview = getResidentBrowserWebview("browser-upstream");
    if (!webview) throw new Error("Expected browser webview");
    act(() => {
      dispatchWebviewEvent(webview, "did-fail-load", {
        errorCode: -2,
        errorDescription: "Guest crashed",
        isMainFrame: true,
        validatedURL: "https://example.test/start",
      });
    });
    expect(useBrowserStore.getState().browsersById["browser-upstream"]?.lastError).toBe(
      "Guest crashed: https://example.test/start",
    );

    act(() => {
      dispatchWebviewEvent(webview, "did-navigate", { url: "https://example.test/recovered" });
    });
    expect(useBrowserStore.getState().browsersById["browser-upstream"]).toMatchObject({
      url: "https://example.test/recovered",
      lastError: null,
    });
  });
});
