import { describe, expect, it, vi } from "vitest";
import type { PluginUpdatePreview, PluginUpdateResult } from "@getpaseo/protocol/messages";
import { reviewPluginUpdates, formatUpdatePreview } from "./update.js";
import { withPluginManagementClient, withPluginLogsClient } from "./shared.js";

const mocks = vi.hoisted(() => ({ connectToDaemon: vi.fn() }));
vi.mock("../../utils/client.js", () => ({ connectToDaemon: mocks.connectToDaemon }));

const daemonTarget = { kind: "endpoint" as const, host: "plugin.test:6767" };
const currentIdentity = {
  kind: "git" as const,
  remote: "https://example.test/plugin.git",
  pluginPath: ".",
};

const updatePreview: PluginUpdatePreview = {
  id: "review-plugin",
  outcome: "update",
  current: { identity: currentIdentity, currentRevision: "a".repeat(40) },
  target: { kind: "git", commit: "b".repeat(40) },
  links: ["https://example.test/review"],
  proposal: {
    id: "review-plugin",
    expected: {
      identity: currentIdentity,
      installationRoot: "/plugins/review-plugin",
      revision: "a".repeat(40),
    },
    target: { kind: "git", commit: "b".repeat(40) },
  },
};

const currentPreview: PluginUpdatePreview = {
  id: "stable-plugin",
  outcome: "current",
  current: {
    identity: { kind: "directory", path: "/plugins/stable-plugin" },
    currentRevision: "local",
  },
  links: [],
};

function interaction(overrides: Partial<Parameters<typeof reviewPluginUpdates>[2]> = {}) {
  return {
    interactive: true,
    structured: false,
    write: vi.fn(),
    confirm: vi.fn(async () => true),
    ...overrides,
  };
}

describe("plugin update and management boundaries", () => {
  it("rejects ambiguous selection flags before contacting the daemon", async () => {
    const client = {
      previewPluginUpdates: vi.fn(),
      applyPluginUpdates: vi.fn(),
    };

    await expect(
      reviewPluginUpdates(client, { pluginId: "review-plugin", all: true }, interaction()),
    ).rejects.toThrow("Choose one plugin ID or pass --all");
    await expect(
      reviewPluginUpdates(
        client,
        { pluginId: "review-plugin", ref: "main", version: "1.0.0" },
        interaction(),
      ),
    ).rejects.toThrow("Choose --ref or --version, not both");
    expect(client.previewPluginUpdates).not.toHaveBeenCalled();
  });

  it("formats checked updates, preserves links, and skips installation", async () => {
    const client = {
      previewPluginUpdates: vi.fn(async () => [updatePreview, currentPreview]),
      applyPluginUpdates: vi.fn(async (): Promise<PluginUpdateResult[]> => []),
    };
    const output = interaction();

    const result = await reviewPluginUpdates(
      client,
      { pluginId: "review-plugin", check: true },
      output,
    );

    expect(result).toEqual([updatePreview, currentPreview]);
    expect(output.write).toHaveBeenCalledWith(formatUpdatePreview([updatePreview, currentPreview]));
    expect(client.applyPluginUpdates).not.toHaveBeenCalled();
  });

  it("requires explicit confirmation in structured or noninteractive output", async () => {
    const client = {
      previewPluginUpdates: vi.fn(async () => [updatePreview]),
      applyPluginUpdates: vi.fn(async (): Promise<PluginUpdateResult[]> => []),
    };

    await expect(
      reviewPluginUpdates(
        client,
        { pluginId: "review-plugin" },
        interaction({ interactive: false }),
      ),
    ).rejects.toThrow("Confirmation required; rerun with --yes.");
    await expect(
      reviewPluginUpdates(client, { pluginId: "review-plugin" }, interaction({ structured: true })),
    ).rejects.toThrow("Confirmation required; rerun with --yes.");
    expect(client.applyPluginUpdates).not.toHaveBeenCalled();
  });

  it("returns declined proposals without applying them", async () => {
    const client = {
      previewPluginUpdates: vi.fn(async () => [updatePreview]),
      applyPluginUpdates: vi.fn(async (): Promise<PluginUpdateResult[]> => []),
    };
    const output = interaction({ confirm: vi.fn(async () => false) });

    await expect(
      reviewPluginUpdates(client, { pluginId: "review-plugin" }, output),
    ).resolves.toEqual([{ id: "review-plugin", outcome: "declined" }]);
    expect(output.confirm).toHaveBeenCalledWith("Update review-plugin? [y/N] ");
    expect(client.applyPluginUpdates).not.toHaveBeenCalled();
  });

  it("applies an explicit Git target without prompting and maps daemon results", async () => {
    const applied: PluginUpdateResult = {
      id: "review-plugin",
      outcome: "updated",
      warning: "Restart required",
    };
    const client = {
      previewPluginUpdates: vi.fn(async (input: { target?: { kind: "git"; ref: string } }) => {
        expect(input).toEqual({
          pluginId: "review-plugin",
          target: { kind: "git", ref: "release" },
        });
        return [updatePreview];
      }),
      applyPluginUpdates: vi.fn(async () => [applied]),
    };

    await expect(
      reviewPluginUpdates(client, { pluginId: "review-plugin", ref: "release" }, interaction()),
    ).resolves.toEqual([applied]);
    expect(client.applyPluginUpdates).toHaveBeenCalledWith([updatePreview.proposal]);
  });

  it("closes gated plugin clients on unsupported hosts and on callback failure", async () => {
    const unsupported = {
      getLastServerInfoMessage: vi.fn(() => ({ features: { pluginManagement: false } })),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(unsupported);

    await expect(
      withPluginManagementClient(daemonTarget, async () => "unused"),
    ).rejects.toMatchObject({
      code: "DAEMON_UPDATE_REQUIRED",
      message: "Update the host to use plugin management.",
    });
    expect(unsupported.close).toHaveBeenCalledOnce();

    const supported = {
      getLastServerInfoMessage: vi.fn(() => ({ features: { pluginLogs: true } })),
      getPluginLogs: vi.fn(async () => []),
      close: vi.fn(async () => undefined),
    };
    mocks.connectToDaemon.mockResolvedValue(supported);
    await expect(
      withPluginLogsClient(daemonTarget, async () => {
        throw new Error("log stream failed");
      }),
    ).rejects.toThrow("log stream failed");
    expect(supported.close).toHaveBeenCalledOnce();
  });
});
