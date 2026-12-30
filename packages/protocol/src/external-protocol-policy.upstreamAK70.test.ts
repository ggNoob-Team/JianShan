import { describe, expect, it, vi } from "vitest";
import {
  createExternalProtocolPolicy,
  type ExternalProtocolPromptResult,
  type ExternalProtocolPrompter,
  type ExternalProtocolStorage,
} from "./external-protocol-policy.js";

type NavigationPlatform = "desktop" | "mobile";

interface NavigationContext {
  platform: NavigationPlatform;
  surface: "chat" | "terminal";
}

function createStorage(initial: readonly string[] = []): ExternalProtocolStorage & {
  saved: string[][];
} {
  let data = [...initial];
  const saved: string[][] = [];
  return {
    saved,
    async load() {
      return data;
    },
    async save(protocols) {
      data = [...protocols];
      saved.push([...protocols]);
    },
  };
}

describe("external protocol policy upstream behavior", () => {
  it.each<NavigationPlatform>(["desktop", "mobile"])(
    "normalizes persisted approvals and applies the allow/deny matrix on %s",
    async (platform) => {
      const storage = createStorage([
        " VSCODE: ",
        "vscode:",
        "https:",
        "PASEO:",
        "file:",
        "not a protocol",
      ]);
      const prompt = vi.fn<ExternalProtocolPrompter<NavigationContext>>();
      const policy = createExternalProtocolPolicy<NavigationContext>({ storage, prompt });

      expect(await policy.listAllowedProtocols()).toEqual(["vscode:"]);
      expect(await policy.authorize("VSCODE://vscode-remote/ssh-remote+box/workspace/app.ts")).toBe(
        true,
      );
      expect(await policy.authorize("https://paseo.sh/docs?platform=" + platform)).toBe(true);
      expect(await policy.authorize("paseo://settings/general")).toBe(false);
      expect(await policy.authorize("paseo://pair#offer=secret")).toBe(false);
      expect(await policy.authorize("file:///tmp/agent.log")).toBe(false);
      expect(await policy.authorize("intent://scan/#Intent;scheme=zxing;end")).toBe(false);
      expect(await policy.authorize("not a URL")).toBe(false);
      expect(prompt).not.toHaveBeenCalled();
      expect(storage.saved).toEqual([]);
    },
  );

  it.each<
    [NavigationPlatform, ExternalProtocolPromptResult[], number, string[][], boolean, boolean]
  >([
    [
      "desktop",
      [
        { allowed: true, alwaysAllow: true },
        { allowed: false, alwaysAllow: false },
      ],
      2,
      [["vscode:"], []],
      true,
      false,
    ],
    [
      "mobile",
      [
        { allowed: true, alwaysAllow: false },
        { allowed: false, alwaysAllow: false },
        { allowed: true, alwaysAllow: true },
      ],
      3,
      [[], ["vscode:"]],
      false,
      true,
    ],
  ])(
    "preserves each platform's user choice and restores prompting after reset on %s",
    async (
      platform,
      promptResults,
      expectedPromptCount,
      expectedSaves,
      remembersChoice,
      approvesAfterReset,
    ) => {
      const storage = createStorage();
      const prompt = vi
        .fn<ExternalProtocolPrompter<NavigationContext>>()
        .mockResolvedValueOnce(promptResults[0])
        .mockResolvedValueOnce(promptResults[1])
        .mockResolvedValueOnce(promptResults[2] ?? { allowed: false, alwaysAllow: false });
      const policy = createExternalProtocolPolicy<NavigationContext>({ storage, prompt });
      const context: NavigationContext = { platform, surface: "terminal" };
      const url = "VSCODE://vscode-remote/ssh-remote+box/workspace/app.ts";
      const canonicalUrl = "vscode://vscode-remote/ssh-remote+box/workspace/app.ts";

      expect(await policy.authorize(url, context)).toBe(true);
      expect(prompt).toHaveBeenNthCalledWith(1, {
        protocol: "vscode:",
        url: canonicalUrl,
        context,
      });
      expect(await policy.listAllowedProtocols()).toEqual(remembersChoice ? ["vscode:"] : []);

      expect(await policy.authorize(canonicalUrl, context)).toBe(remembersChoice);
      expect(prompt).toHaveBeenCalledTimes(remembersChoice ? 1 : 2);
      if (!remembersChoice) {
        expect(prompt).toHaveBeenNthCalledWith(2, {
          protocol: "vscode:",
          url: canonicalUrl,
          context,
        });
      }

      await policy.resetAllowedProtocols();
      expect(await policy.listAllowedProtocols()).toEqual([]);
      expect(storage.saved).toEqual(expectedSaves.slice(0, platform === "desktop" ? 2 : 1));

      expect(await policy.authorize(canonicalUrl, context)).toBe(approvesAfterReset);
      expect(prompt).toHaveBeenCalledTimes(expectedPromptCount);
      expect(prompt).toHaveBeenLastCalledWith({
        protocol: "vscode:",
        url: canonicalUrl,
        context,
      });
      expect(storage.saved).toEqual(expectedSaves);
    },
  );
});
