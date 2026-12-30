import { describe, expect, it } from "vitest";
import type {
  BrowserAutomationCommand,
  BrowserAutomationExecuteRequest,
} from "@getpaseo/protocol/browser-automation/rpc-schemas";
import type {
  AutomationExecutionContext,
  BrowserRegistry,
  TabContents,
  TabImage,
} from "./service.js";
import type { IsolatedKeyboardInputEvent } from "./trusted-input.js";
import { BrowserSnapshotEngine } from "./snapshot-engine.js";
import { executeAutomationCommand as runAutomationCommand } from "./service.js";

const AUTOMATION_CONTEXT: AutomationExecutionContext = {
  serverId: "server-a",
  uploadRoot: "/tmp/workspace",
};
function executeAutomationCommand(
  automationRequest: BrowserAutomationExecuteRequest,
  browserRegistry: BrowserRegistry,
  options?: { snapshotEngine?: BrowserSnapshotEngine },
) {
  return runAutomationCommand(automationRequest, browserRegistry, AUTOMATION_CONTEXT, options);
}

const BROWSER_ID = "55555555-5555-4555-8555-555555555555";
const WORKSPACE_ID = "lane-i-g-workspace";

class LaneImage implements TabImage {
  public toPNG(): Uint8Array {
    return new Uint8Array([1, 2, 3]);
  }

  public getSize(): { width: number; height: number } {
    return { width: 1, height: 1 };
  }
  public toBitmap(): Uint8Array {
    return new Uint8Array([0, 0, 0, 255]);
  }
}

class LaneTab implements TabContents {
  public destroyed = false;
  public readonly inputEvents: IsolatedKeyboardInputEvent[] = [];
  public readonly scripts: string[] = [];
  public readonly loadedUrls: string[] = [];
  public readonly navigation: string[] = [];
  public readonly consoleMessages = [
    { level: "warn", message: "offline warning", source: "fixture", line: 7, timestamp: 1 },
  ];
  public networkResult: unknown = JSON.stringify([
    { url: "https://example.test/api", type: "fetch", startTime: 1, duration: 2 },
  ]);
  public throwOnEvaluate = false;

  public readonly id = 505;

  public getURL(): string {
    return this.loadedUrls.at(-1) ?? "https://example.test";
  }
  public getTitle(): string {
    return "Lane I browser";
  }
  public canGoBack(): boolean {
    return true;
  }
  public canGoForward(): boolean {
    return false;
  }
  public isLoading(): boolean {
    return false;
  }
  public isDestroyed(): boolean {
    return this.destroyed;
  }
  public async executeJavaScript(code: string): Promise<unknown> {
    this.scripts.push(code);
    if (this.throwOnEvaluate && code.includes("__PASEO_BROWSER_EVALUATE__")) {
      throw new Error("page execution failed");
    }
    if (code.includes("performance.getEntriesByType")) return this.networkResult;
    return { ok: true, resultJson: '"result"', truncated: false };
  }
  public async loadURL(url: string): Promise<void> {
    this.loadedUrls.push(url);
  }
  public goBack(): void {
    this.navigation.push("back");
  }
  public goForward(): void {
    this.navigation.push("forward");
  }
  public reload(): void {
    this.navigation.push("reload");
  }
  public async captureFrame(): Promise<TabImage> {
    return new LaneImage();
  }
  public decodePng(): TabImage {
    return new LaneImage();
  }

  public invalidate(): void {}
  public async withFrameProduction<T>(capture: () => Promise<T>): Promise<T> {
    return capture();
  }
  public sendInputEvent(event: IsolatedKeyboardInputEvent): void {
    this.inputEvents.push(event);
  }
  public async insertText(): Promise<void> {}
  public getConsoleMessages(): typeof this.consoleMessages {
    return this.consoleMessages;
  }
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

function makeRequest(command: BrowserAutomationCommand): BrowserAutomationExecuteRequest {
  return {
    type: "browser.automation.execute.request",
    requestId: `lane-i-g-${command.command}`,
    workspaceId: WORKSPACE_ID,
    command,
  };
}

describe("browser automation service lane I-g behavior", () => {
  it("returns explicit unsupported results when trusted input or CDP is unavailable", async () => {
    const tab = new LaneTab();
    const browser = makeRegistry(tab);
    const commands: BrowserAutomationCommand[] = [
      { command: "hover", args: { browserId: BROWSER_ID, ref: "@e1" } },
      { command: "drag", args: { browserId: BROWSER_ID, sourceRef: "@e1", targetRef: "@e2" } },
      { command: "type", args: { browserId: BROWSER_ID, text: "hello" } },
      { command: "scroll", args: { browserId: BROWSER_ID, deltaX: 0, deltaY: 10 } },
      { command: "screenshot", args: { browserId: BROWSER_ID, fullPage: true } },
      { command: "upload", args: { browserId: BROWSER_ID, ref: "@e1", filePaths: ["file.txt"] } },
    ];

    const results = await Promise.all(
      commands.map((command) => executeAutomationCommand(makeRequest(command), browser)),
    );

    expect(results).toEqual([
      {
        requestId: "lane-i-g-hover",
        ok: false,
        error: {
          code: "browser_unsupported",
          message: "browser_hover requires trusted browser input",
          retryable: false,
        },
      },
      {
        requestId: "lane-i-g-drag",
        ok: false,
        error: {
          code: "browser_unsupported",
          message: "browser_drag requires trusted browser input",
          retryable: false,
        },
      },
      {
        requestId: "lane-i-g-type",
        ok: true,
        result: { command: "type", browserId: BROWSER_ID },
      },
      {
        requestId: "lane-i-g-scroll",
        ok: false,
        error: {
          code: "browser_unsupported",
          message: "browser_scroll requires trusted browser input",
          retryable: false,
        },
      },
      {
        requestId: "lane-i-g-screenshot",
        ok: false,
        error: {
          code: "browser_unsupported",
          message: "browser_screenshot fullPage requires CDP",
          retryable: false,
        },
      },
      {
        requestId: "lane-i-g-upload",
        ok: false,
        error: {
          code: "browser_unsupported",
          message: "browser_upload requires CDP",
          retryable: false,
        },
      },
    ]);
  });

  it("returns bounded logs and preserves evaluate failures as actionable errors", async () => {
    const tab = new LaneTab();
    const browser = makeRegistry(tab);
    const logs = await executeAutomationCommand(
      makeRequest({ command: "logs", args: { browserId: BROWSER_ID, maxEntries: 1 } }),
      browser,
    );
    tab.throwOnEvaluate = true;
    const evaluate = await executeAutomationCommand(
      makeRequest({ command: "evaluate", args: { browserId: BROWSER_ID, function: "() => 1" } }),
      browser,
    );

    expect(logs).toEqual({
      requestId: "lane-i-g-logs",
      ok: true,
      result: {
        command: "logs",
        browserId: BROWSER_ID,
        console: tab.consoleMessages,
        network: [{ url: "https://example.test/api", type: "fetch", startTime: 1, duration: 2 }],
      },
    });
    expect(evaluate).toEqual({
      requestId: "lane-i-g-evaluate",
      ok: false,
      error: {
        code: "browser_unknown_error",
        message: "page execution failed",
        retryable: false,
      },
    });
  });

  it("dispatches a ref-free keypress and clears navigation state after reload", async () => {
    const tab = new LaneTab();
    const browser = makeRegistry(tab);
    const keypress = await executeAutomationCommand(
      makeRequest({ command: "keypress", args: { browserId: BROWSER_ID, key: "Enter" } }),
      browser,
    );
    const reload = await executeAutomationCommand(
      makeRequest({ command: "reload", args: { browserId: BROWSER_ID } }),
      browser,
    );

    expect(keypress).toEqual({
      requestId: "lane-i-g-keypress",
      ok: true,
      result: { command: "keypress", browserId: BROWSER_ID, key: "Enter" },
    });
    expect(tab.inputEvents).toEqual([
      { type: "keyDown", keyCode: "Enter", skipIfUnhandled: true },
      { type: "keyUp", keyCode: "Enter", skipIfUnhandled: true },
    ]);
    expect(reload).toEqual({
      requestId: "lane-i-g-reload",
      ok: true,
      result: { command: "reload", browserId: BROWSER_ID },
    });
    expect(tab.navigation).toEqual(["reload"]);
  });
});
