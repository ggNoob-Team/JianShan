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
import type { IsolatedKeyboardInputEvent } from "./trusted-input.js";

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

const browserId = "33333333-3333-4333-8333-333333333333";
const workspaceId = "workspace-select";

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

class SelectTab implements TabContents {
  public readonly scripts: string[] = [];
  public destroyed = false;
  public loadedUrls: string[] = [];

  public get id(): number {
    return 303;
  }
  public getURL(): string {
    return this.loadedUrls.at(-1) ?? "https://example.test/form";
  }
  public getTitle(): string {
    return "Select fixture";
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
    if (code.includes("__PASEO_ARIA_SNAPSHOT__")) {
      return {
        marker: "__PASEO_ARIA_SNAPSHOT__",
        root: {
          kind: "role",
          role: "document",
          name: "Select fixture",
          tagName: "document",
          attributes: [],
          children: [
            {
              kind: "role",
              role: "combobox",
              name: "Country",
              tagName: "select",
              attributes: [],
              ref: "@country",
              fingerprint: {
                role: "combobox",
                name: "Country",
                tagName: "select",
                type: "",
                ariaLabel: "",
              },
              children: [],
            },
          ],
        },
        refs: [
          {
            ref: "@country",
            fingerprint: {
              role: "combobox",
              name: "Country",
              tagName: "select",
              type: "",
              ariaLabel: "",
            },
          },
        ],
        truncated: false,
        stats: { nodeCount: 2, refCount: 1, textLength: 0, maxDepth: 1 },
      };
    }
    return true;
  }
  public async loadURL(url: string): Promise<void> {
    this.loadedUrls.push(url);
  }
  public goBack(): void {}
  public goForward(): void {}
  public reload(): void {}
  public async captureFrame(_signal: AbortSignal): Promise<TabImage> {
    throw new Error("not used");
  }
  public decodePng(): TabImage {
    return new LaneImage();
  }

  public invalidate(): void {}
  public async withFrameProduction<T>(capture: () => Promise<T>): Promise<T> {
    return capture();
  }
  public sendInputEvent(_event: IsolatedKeyboardInputEvent): void {}
  public async insertText(): Promise<void> {}
}

function makeRequest(command: BrowserAutomationCommand): BrowserAutomationExecuteRequest {
  return {
    type: "browser.automation.execute.request",
    requestId: `desktop70-${command.command}`,
    workspaceId,
    command,
  };
}

function registryFor(tab: TabContents): BrowserRegistry {
  return {
    listRegisteredBrowserIdsForWorkspace: (scope) =>
      scope.serverId === "server-a" && scope.workspaceId === workspaceId ? [browserId] : [],
    getTabContents: (id) => (id === browserId ? tab : null),
    getBrowserScope: (id) => (id === browserId ? { serverId: "server-a", workspaceId } : null),
    getWorkspaceActiveBrowserId: (scope) =>
      scope.serverId === "server-a" && scope.workspaceId === workspaceId ? browserId : null,
  };
}

describe("browser automation service uncovered command paths", () => {
  it("selects an option through the snapshot ref and reports the selected value", async () => {
    const tab = new SelectTab();
    const registry = registryFor(tab);
    const snapshotEngine = new BrowserSnapshotEngine();

    await executeAutomationCommand(
      makeRequest({ command: "snapshot", args: { browserId } }),
      registry,
      { snapshotEngine },
    );
    const result = await executeAutomationCommand(
      makeRequest({ command: "select", args: { browserId, ref: "@country", value: "JP" } }),
      registry,
      { snapshotEngine },
    );

    expect(result).toEqual({
      requestId: "desktop70-select",
      ok: true,
      result: { command: "select", browserId, ref: "@country", value: "JP" },
    });
    expect(tab.scripts.at(-1)).toContain("JP");
  });

  it("returns a stale-ref failure when select runs without a current snapshot", async () => {
    const result = await executeAutomationCommand(
      makeRequest({ command: "select", args: { browserId, ref: "@country", value: "JP" } }),
      registryFor(new SelectTab()),
      { snapshotEngine: new BrowserSnapshotEngine() },
    );

    expect(result).toEqual({
      requestId: "desktop70-select",
      ok: false,
      error: {
        code: "browser_stale_ref",
        message: "Browser element reference @country is stale. Take a new snapshot and try again.",
        retryable: false,
      },
    });
  });

  it.each([
    ["new_tab", "browser_new_tab is handled by the app runtime."],
    ["resize", "browser_resize is handled by the app runtime."],
    ["close_tab", "browser_close_tab is handled by the app runtime."],
  ] as const)("keeps %s ownership in the app runtime", (command, message) => {
    const result = executeAutomationCommand(
      makeRequest({ command, args: {} } as BrowserAutomationCommand),
      registryFor(new SelectTab()),
    );

    expect(result).toEqual({
      requestId: `desktop70-${command}`,
      ok: false,
      error: { code: "browser_unsupported", message, retryable: false },
    });
  });
});
