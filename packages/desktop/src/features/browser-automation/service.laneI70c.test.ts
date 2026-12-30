import { describe, expect, it } from "vitest";
import type {
  BrowserAutomationCommand,
  BrowserAutomationExecuteRequest,
} from "@getpaseo/protocol/browser-automation/rpc-schemas";
import { BrowserSnapshotEngine } from "./snapshot-engine.js";
import type {
  AutomationExecutionContext,
  BrowserRegistry,
  TabContents,
  TabImage,
} from "./service.js";
import { executeAutomationCommand as runAutomationCommand } from "./service.js";

const AUTOMATION_CONTEXT: AutomationExecutionContext = {
  serverId: "server-a",
  uploadRoot: process.cwd(),
};
function executeAutomationCommand(
  automationRequest: BrowserAutomationExecuteRequest,
  browserRegistry: BrowserRegistry,
  options?: { snapshotEngine?: BrowserSnapshotEngine },
) {
  return runAutomationCommand(automationRequest, browserRegistry, AUTOMATION_CONTEXT, options);
}

const BROWSER_ID = "44444444-4444-4444-8444-444444444444";
const WORKSPACE_ID = "lane-i-workspace";

class LaneImage implements TabImage {
  public toPNG(): Uint8Array {
    return new Uint8Array([137, 80, 78, 71]);
  }

  public getSize(): { width: number; height: number } {
    return { width: 320, height: 200 };
  }
  public toBitmap(): Uint8Array {
    return new Uint8Array([0, 0, 0, 255]);
  }
}

class LaneTab implements TabContents {
  public url = "https://example.test/start";
  public bodyText = "ready";
  public destroyed = false;
  public canNavigateBack = true;
  public canNavigateForward = true;
  public readonly loadedUrls: string[] = [];
  public readonly navigationActions: string[] = [];
  public readonly scripts: string[] = [];
  public readonly debugCommands: Array<{ command: string; params: Record<string, unknown> }> = [];
  public readonly inputFiles: string[] = [];
  public frameCaptureCount = 0;
  public frameProductionCount = 0;

  public readonly id = 404;

  public getURL(): string {
    return this.loadedUrls.at(-1) ?? this.url;
  }

  public getTitle(): string {
    return "Lane browser";
  }

  public canGoBack(): boolean {
    return this.canNavigateBack;
  }

  public canGoForward(): boolean {
    return this.canNavigateForward;
  }

  public isLoading(): boolean {
    return false;
  }

  public isDestroyed(): boolean {
    return this.destroyed;
  }

  public async executeJavaScript(code: string): Promise<unknown> {
    this.scripts.push(code);
    if (code.includes("document.body.innerText")) {
      return this.bodyText;
    }
    if (code.includes("requestAnimationFrame")) {
      return undefined;
    }
    if (code.includes("window.innerWidth") && code.includes("window.innerHeight")) {
      return { x: 160, y: 100 };
    }
    if (code.includes("performance.getEntriesByType")) {
      return JSON.stringify([]);
    }
    if (code.includes("__PASEO_ARIA_SNAPSHOT__")) {
      return {
        marker: "__PASEO_ARIA_SNAPSHOT__",
        root: {
          kind: "role",
          role: "document",
          name: "Lane browser",
          tagName: "document",
          children: [
            {
              kind: "role",
              role: "textbox",
              name: "Upload",
              tagName: "input",
              ref: "@e1",
              fingerprint: {
                role: "textbox",
                name: "Upload",
                tagName: "input",
                type: "file",
                ariaLabel: "",
              },
              children: [],
            },
          ],
        },
        refs: [
          {
            ref: "@e1",
            fingerprint: {
              role: "textbox",
              name: "Upload",
              tagName: "input",
              type: "file",
              ariaLabel: "",
            },
          },
        ],
        truncated: false,
        stats: { nodeCount: 2, refCount: 1, textLength: 0 },
      };
    }
    return { ok: true, resultJson: "null" };
  }

  public async loadURL(url: string): Promise<void> {
    this.loadedUrls.push(url);
  }

  public goBack(): void {
    this.navigationActions.push("back");
  }

  public goForward(): void {
    this.navigationActions.push("forward");
  }

  public reload(): void {
    this.navigationActions.push("reload");
  }

  public async captureFrame(_signal: AbortSignal): Promise<TabImage> {
    this.frameCaptureCount += 1;
    if (this.destroyed) {
      throw new Error("Browser tab has been closed");
    }
    return new LaneImage();
  }

  public decodePng(): TabImage {
    return new LaneImage();
  }

  public invalidate(): void {}

  public async withFrameProduction<T>(capture: () => Promise<T>): Promise<T> {
    this.frameProductionCount += 1;
    return capture();
  }

  public sendInputEvent(): void {}

  public async insertText(): Promise<void> {}

  public getConsoleMessages(): [] {
    return [];
  }

  public async sendDebugCommand(
    command: string,
    params: Record<string, unknown> = {},
  ): Promise<unknown> {
    this.debugCommands.push({ command, params });
    if (command === "Page.getLayoutMetrics") {
      return {
        cssLayoutViewport: { clientWidth: 320, clientHeight: 200 },
        cssContentSize: { width: 640, height: 900 },
      };
    }
    if (command === "Page.captureScreenshot") {
      return { data: "full-page-png" };
    }
    if (command === "Runtime.evaluate") {
      return { result: { objectId: "object-1" } };
    }
    if (command === "DOM.describeNode") {
      return { node: { backendNodeId: 99 } };
    }
    if (command === "DOM.setFileInputFiles") {
      const files = params.files;
      if (Array.isArray(files) && files.every((file): file is string => typeof file === "string")) {
        this.inputFiles.push(...files);
      }
    }
    return { ok: true };
  }
}

function makeRequest(
  command: BrowserAutomationCommand,
  cwd?: string,
): BrowserAutomationExecuteRequest {
  return {
    type: "browser.automation.execute.request",
    requestId: `lane-i-${command.command}`,
    workspaceId: WORKSPACE_ID,
    ...(cwd ? { cwd } : {}),
    command,
  };
}

function makeRegistry(tab: TabContents): BrowserRegistry {
  return {
    listRegisteredBrowserIdsForWorkspace: (scope) =>
      scope.serverId === "server-a" && scope.workspaceId === WORKSPACE_ID ? [BROWSER_ID] : [],
    getTabContents: (browserId) => (browserId === BROWSER_ID ? tab : null),
    getBrowserScope: (browserId) =>
      browserId === BROWSER_ID ? { serverId: "server-a", workspaceId: WORKSPACE_ID } : null,
    getWorkspaceActiveBrowserId: (scope) =>
      scope.serverId === "server-a" && scope.workspaceId === WORKSPACE_ID ? BROWSER_ID : null,
  };
}

describe("browser automation service lane I behavior", () => {
  it("rejects unsafe navigation before touching the tab and accepts HTTP navigation", async () => {
    const tab = new LaneTab();
    const browser = makeRegistry(tab);

    const denied = await executeAutomationCommand(
      makeRequest({
        command: "navigate",
        args: { browserId: BROWSER_ID, url: "file:///etc/passwd" },
      }),
      browser,
    );
    const allowed = await executeAutomationCommand(
      makeRequest({
        command: "navigate",
        args: { browserId: BROWSER_ID, url: "https://example.test/next" },
      }),
      browser,
    );

    expect(denied).toEqual({
      requestId: "lane-i-navigate",
      ok: false,
      error: {
        code: "browser_denied",
        message: "Browser navigation only supports http and https URLs.",
        retryable: false,
      },
    });
    expect(allowed).toEqual({
      requestId: "lane-i-navigate",
      ok: true,
      result: { command: "navigate", browserId: BROWSER_ID, url: "https://example.test/next" },
    });
    expect(tab.loadedUrls).toEqual(["https://example.test/next"]);
  });

  it("dispatches history actions only when the tab reports a matching entry", async () => {
    const tab = new LaneTab();
    const browser = makeRegistry(tab);

    const back = await executeAutomationCommand(
      makeRequest({ command: "back", args: { browserId: BROWSER_ID } }),
      browser,
    );
    const forward = await executeAutomationCommand(
      makeRequest({ command: "forward", args: { browserId: BROWSER_ID } }),
      browser,
    );
    const reload = await executeAutomationCommand(
      makeRequest({ command: "reload", args: { browserId: BROWSER_ID } }),
      browser,
    );
    tab.canNavigateBack = false;
    const unavailable = await executeAutomationCommand(
      makeRequest({ command: "back", args: { browserId: BROWSER_ID } }),
      browser,
    );

    expect(back).toEqual({
      requestId: "lane-i-back",
      ok: true,
      result: { command: "back", browserId: BROWSER_ID },
    });
    expect(forward).toEqual({
      requestId: "lane-i-forward",
      ok: true,
      result: { command: "forward", browserId: BROWSER_ID },
    });
    expect(reload).toEqual({
      requestId: "lane-i-reload",
      ok: true,
      result: { command: "reload", browserId: BROWSER_ID },
    });
    expect(unavailable).toEqual({
      requestId: "lane-i-back",
      ok: false,
      error: {
        code: "browser_denied",
        message: "There is nothing to go back to.",
        retryable: false,
      },
    });
    expect(tab.navigationActions).toEqual(["back", "forward", "reload"]);
  });

  it("waits on URL and text conditions and reports missing conditions explicitly", async () => {
    const tab = new LaneTab();
    const browser = makeRegistry(tab);

    const url = await executeAutomationCommand(
      makeRequest({ command: "wait", args: { browserId: BROWSER_ID, url: "example.test" } }),
      browser,
    );
    const text = await executeAutomationCommand(
      makeRequest({ command: "wait", args: { browserId: BROWSER_ID, text: "ready" } }),
      browser,
    );
    const missing = await executeAutomationCommand(
      makeRequest({ command: "wait", args: { browserId: BROWSER_ID } }),
      browser,
    );

    expect(url).toEqual({
      requestId: "lane-i-wait",
      ok: true,
      result: { command: "wait", browserId: BROWSER_ID, matched: "url" },
    });
    expect(text).toEqual({
      requestId: "lane-i-wait",
      ok: true,
      result: { command: "wait", browserId: BROWSER_ID, matched: "text" },
    });
    expect(missing).toEqual({
      requestId: "lane-i-wait",
      ok: false,
      error: {
        code: "browser_unsupported",
        message: "browser_wait requires text or url",
        retryable: false,
      },
    });
  });

  it("captures viewport and full-page screenshots with their dimensions", async () => {
    const tab = new LaneTab();
    const browser = makeRegistry(tab);

    const viewport = await executeAutomationCommand(
      makeRequest({ command: "screenshot", args: { browserId: BROWSER_ID, fullPage: false } }),
      browser,
    );
    const fullPage = await executeAutomationCommand(
      makeRequest({ command: "screenshot", args: { browserId: BROWSER_ID, fullPage: true } }),
      browser,
    );

    expect(viewport).toEqual({
      requestId: "lane-i-screenshot",
      ok: true,
      result: {
        command: "screenshot",
        browserId: BROWSER_ID,
        mimeType: "image/png",
        dataBase64: "iVBORw==",
        width: 320,
        height: 200,
      },
    });
    expect(fullPage).toEqual({
      requestId: "lane-i-screenshot",
      ok: true,
      result: {
        command: "screenshot",
        browserId: BROWSER_ID,
        mimeType: "image/png",
        dataBase64: "full-page-png",
        width: 640,
        height: 900,
      },
    });
    expect(tab.frameCaptureCount).toBe(1);
    expect(tab.frameProductionCount).toBe(2);
  });

  it("keeps upload files inside the request workspace and sends resolved paths to CDP", async () => {
    const tab = new LaneTab();
    const browser = makeRegistry(tab);
    const snapshotEngine = new BrowserSnapshotEngine();
    await executeAutomationCommand(
      makeRequest({ command: "snapshot", args: { browserId: BROWSER_ID } }),
      browser,
      { snapshotEngine },
    );

    const outside = await executeAutomationCommand(
      makeRequest(
        {
          command: "upload",
          args: { browserId: BROWSER_ID, ref: "@e1", filePaths: ["../secret.txt"] },
        },
        "/tmp/workspace",
      ),
      browser,
      { snapshotEngine },
    );
    const inside = await executeAutomationCommand(
      makeRequest(
        {
          command: "upload",
          args: {
            browserId: BROWSER_ID,
            ref: "@e1",
            filePaths: [
              "packages/desktop/src/features/browser-automation/service.laneI70c.test.ts",
            ],
          },
        },
        process.cwd(),
      ),
      browser,
      { snapshotEngine },
    );

    expect(outside).toEqual({
      requestId: "lane-i-upload",
      ok: false,
      error: {
        code: "browser_unsupported",
        message: "browser_upload only accepts files inside the agent workspace.",
        retryable: false,
      },
    });
    expect(inside).toEqual({
      requestId: "lane-i-upload",
      ok: true,
      result: {
        command: "upload",
        browserId: BROWSER_ID,
        ref: "@e1",
        filePaths: [
          `${process.cwd()}/packages/desktop/src/features/browser-automation/service.laneI70c.test.ts`,
        ],
      },
    });
    expect(tab.inputFiles).toEqual([
      `${process.cwd()}/packages/desktop/src/features/browser-automation/service.laneI70c.test.ts`,
    ]);
  });
});
