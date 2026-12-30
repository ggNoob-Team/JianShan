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
import { BrowserTabClosedError, executeAutomationCommand, hasPaintedPixels } from "./service.js";
import type { IsolatedKeyboardInputEvent } from "./trusted-input.js";

const BROWSER_ID = "77777777-7777-4777-8777-777777777777";
const SCOPE = { serverId: "server-upstream", workspaceId: "workspace-upstream" };
const CONTEXT: AutomationExecutionContext = { serverId: SCOPE.serverId, uploadRoot: null };

class RecoveryImage implements TabImage {
  public toPNG(): Uint8Array {
    return new Uint8Array([1, 2, 3]);
  }
  public getSize(): { width: number; height: number } {
    return { width: 2, height: 2 };
  }
  public toBitmap(): Uint8Array {
    return new Uint8Array([0, 0, 0, 255]);
  }
}

class RecoveryTab implements TabContents {
  public destroyed = false;
  public failEvaluate = true;
  public failCapture = true;
  public readonly loadedUrls: string[] = [];
  public readonly scripts: string[] = [];
  public readonly id = 777;

  public getURL(): string {
    return this.loadedUrls.at(-1) ?? "https://example.test/start";
  }
  public getTitle(): string {
    return "Recovery fixture";
  }
  public canGoBack(): boolean {
    return false;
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
    if (code.includes("__PASEO_BROWSER_EVALUATE__") && this.failEvaluate) {
      throw new Error("page temporarily unavailable");
    }
    if (code.includes("__PASEO_BROWSER_EVALUATE__")) {
      return { ok: true, resultJson: '"recovered"', truncated: false };
    }
    return undefined;
  }
  public async loadURL(url: string): Promise<void> {
    this.loadedUrls.push(url);
  }
  public goBack(): void {}
  public goForward(): void {}
  public reload(): void {}
  public async captureFrame(): Promise<TabImage> {
    if (this.failCapture) throw new BrowserTabClosedError();
    return new RecoveryImage();
  }
  public decodePng(png: Uint8Array): TabImage {
    return png.length > 0 ? new RecoveryImage() : new RecoveryImage();
  }
  public invalidate(): void {}
  public async withFrameProduction<T>(capture: () => Promise<T>): Promise<T> {
    return capture();
  }
  public sendInputEvent(_event: IsolatedKeyboardInputEvent): void {}
  public async insertText(): Promise<void> {}
}

function registry(tab: TabContents): BrowserRegistry {
  return {
    listRegisteredBrowserIdsForWorkspace: (scope) =>
      scope.serverId === SCOPE.serverId && scope.workspaceId === SCOPE.workspaceId
        ? [BROWSER_ID]
        : [],
    getTabContents: (browserId) => (browserId === BROWSER_ID ? tab : null),
    getBrowserScope: (browserId) => (browserId === BROWSER_ID ? SCOPE : null),
    getWorkspaceActiveBrowserId: (scope) =>
      scope.serverId === SCOPE.serverId && scope.workspaceId === SCOPE.workspaceId
        ? BROWSER_ID
        : null,
  };
}

function request(command: BrowserAutomationCommand): BrowserAutomationExecuteRequest {
  return {
    type: "browser.automation.execute.request",
    requestId: `upstream-i70-${command.command}`,
    workspaceId: SCOPE.workspaceId,
    command,
  };
}

describe("browser automation service upstream recovery behavior", () => {
  it("turns a page evaluation failure into an error, then succeeds after the page recovers", async () => {
    const tab = new RecoveryTab();
    const browser = registry(tab);
    const command = (): BrowserAutomationCommand => ({
      command: "evaluate",
      args: { browserId: BROWSER_ID, function: "() => 'recovered'" },
    });

    const failed = await executeAutomationCommand(request(command()), browser, CONTEXT);
    tab.failEvaluate = false;
    const recovered = await executeAutomationCommand(request(command()), browser, CONTEXT);

    expect(failed).toEqual({
      requestId: "upstream-i70-evaluate",
      ok: false,
      error: {
        code: "browser_unknown_error",
        message: "page temporarily unavailable",
        retryable: false,
      },
    });
    expect(recovered).toEqual({
      requestId: "upstream-i70-evaluate",
      ok: true,
      result: {
        command: "evaluate",
        browserId: BROWSER_ID,
        resultJson: '"recovered"',
        truncated: false,
      },
    });
  });

  it("reports a closed screenshot tab, then captures successfully after reconnect recovery", async () => {
    const tab = new RecoveryTab();
    const browser = registry(tab);
    const command: BrowserAutomationCommand = {
      command: "screenshot",
      args: { browserId: BROWSER_ID, fullPage: false },
    };

    const failed = await executeAutomationCommand(request(command), browser, CONTEXT);
    tab.failCapture = false;
    const recovered = await executeAutomationCommand(request(command), browser, CONTEXT);

    expect(failed).toEqual({
      requestId: "upstream-i70-screenshot",
      ok: false,
      error: {
        code: "browser_tab_closed",
        message: `Browser tab ${BROWSER_ID} has been closed`,
        retryable: false,
      },
    });
    expect(recovered).toEqual({
      requestId: "upstream-i70-screenshot",
      ok: true,
      result: {
        command: "screenshot",
        browserId: BROWSER_ID,
        mimeType: "image/png",
        dataBase64: "AQID",
        width: 2,
        height: 2,
      },
    });
    expect(hasPaintedPixels(new RecoveryImage())).toBe(true);
  });

  it("denies unsafe navigation without loading it, then accepts HTTP navigation", async () => {
    const tab = new RecoveryTab();
    const browser = registry(tab);

    const denied = await executeAutomationCommand(
      request({ command: "navigate", args: { browserId: BROWSER_ID, url: "file:///etc/passwd" } }),
      browser,
      CONTEXT,
    );
    const allowed = await executeAutomationCommand(
      request({
        command: "navigate",
        args: { browserId: BROWSER_ID, url: "https://example.test/recovered" },
      }),
      browser,
      CONTEXT,
    );

    expect(denied).toEqual({
      requestId: "upstream-i70-navigate",
      ok: false,
      error: {
        code: "browser_denied",
        message: "Browser navigation only supports http and https URLs.",
        retryable: false,
      },
    });
    expect(allowed).toEqual({
      requestId: "upstream-i70-navigate",
      ok: true,
      result: { command: "navigate", browserId: BROWSER_ID, url: "https://example.test/recovered" },
    });
    expect(tab.loadedUrls).toEqual(["https://example.test/recovered"]);
  });
});
