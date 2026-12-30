/** @vitest-environment jsdom */

import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface DeferredPatch {
  resolve: (config: MutableDaemonConfig | undefined) => void;
  reject: (error: Error) => void;
}

interface ResetToastProps {
  previous: readonly string[];
  onUndo: (previous: readonly string[]) => void;
}

const mocks = vi.hoisted(() => ({
  config: null as MutableDaemonConfig | null,
  patchConfig:
    vi.fn<(patch: MutableDaemonConfigPatch) => Promise<MutableDaemonConfig | undefined>>(),
  toast: {
    error: vi.fn(),
    show: vi.fn(
      (
        _content: React.ReactNode,
        _options: { layout: "action"; durationMs: number; testID: string },
      ) => vi.fn(),
    ),
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => mocks.toast }));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("react-native", () => ({
  Text: ({ children }: { children: React.ReactNode }) => children,
  View: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (
      factory: (theme: {
        spacing: Record<number, number>;
        colors: { foreground: string };
        fontSize: { base: number };
      }) => unknown,
    ) => factory({ spacing: { 3: 0 }, colors: { foreground: "black" }, fontSize: { base: 14 } }),
  },
}));

import { useShownModelsEditor } from "./use-shown-models";

const PROVIDER_ID = "codex";

function configWithShownModels(shownModels: string[]): MutableDaemonConfig {
  return {
    mcp: { injectIntoAgents: false },
    browserTools: { enabled: false },
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
    providers: { [PROVIDER_ID]: { shownModels } },
  };
}

function deferredPatch(): DeferredPatch {
  let resolve!: DeferredPatch["resolve"];
  let reject!: DeferredPatch["reject"];
  const promise = new Promise<MutableDaemonConfig | undefined>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  mocks.patchConfig.mockReturnValueOnce(promise);
  return { resolve, reject };
}

function resetMocks() {
  mocks.config = configWithShownModels(["model-a"]);
  mocks.patchConfig.mockReset();
  mocks.patchConfig.mockResolvedValue(undefined);
  mocks.toast.error.mockReset();
  mocks.toast.show.mockReset();
  mocks.toast.show.mockReturnValue(vi.fn());
}

function editor() {
  return renderHook(() =>
    useShownModelsEditor({
      provider: PROVIDER_ID,
      config: mocks.config,
      patchConfig: mocks.patchConfig,
    }),
  );
}

beforeEach(() => {
  resetMocks();
});

describe("useShownModelsEditor upstream AC70", () => {
  it("updates immediately, sends the complete shown-model list, and rolls back after a failed save", async () => {
    const failed = deferredPatch();
    const rendered = editor();

    act(() => {
      rendered.result.current.toggle("model-b");
    });
    expect(rendered.result.current.shownModels).toEqual(["model-a", "model-b"]);
    expect(mocks.patchConfig).toHaveBeenCalledWith({
      providers: { [PROVIDER_ID]: { shownModels: ["model-a", "model-b"] } },
    });

    await act(async () => {
      failed.reject(new Error("shown-model save failed"));
      await Promise.resolve();
    });
    await waitFor(() => expect(rendered.result.current.shownModels).toEqual(["model-a"]));
    expect(mocks.toast.error).toHaveBeenCalledWith("shown-model save failed");
  });

  it("keeps the newest toggle visible when an older save settles first", async () => {
    const rendered = editor();
    const first = deferredPatch();
    act(() => {
      rendered.result.current.toggle("model-b");
    });
    const second = deferredPatch();
    act(() => {
      rendered.result.current.toggle("model-c");
    });
    expect(rendered.result.current.shownModels).toEqual(["model-a", "model-b", "model-c"]);

    const firstConfig = configWithShownModels(["model-a", "model-b"]);
    mocks.config = firstConfig;
    await act(async () => {
      first.resolve(firstConfig);
      await Promise.resolve();
    });
    expect(rendered.result.current.shownModels).toEqual(["model-a", "model-b", "model-c"]);

    const secondConfig = configWithShownModels(["model-a", "model-b", "model-c"]);
    mocks.config = secondConfig;
    await act(async () => {
      second.resolve(secondConfig);
      await Promise.resolve();
    });
    rendered.rerender();
    await waitFor(() =>
      expect(rendered.result.current.shownModels).toEqual(["model-a", "model-b", "model-c"]),
    );
    expect(mocks.patchConfig).toHaveBeenNthCalledWith(1, {
      providers: { [PROVIDER_ID]: { shownModels: ["model-a", "model-b"] } },
    });
    expect(mocks.patchConfig).toHaveBeenNthCalledWith(2, {
      providers: { [PROVIDER_ID]: { shownModels: ["model-a", "model-b", "model-c"] } },
    });
  });

  it("resets to an empty list and restores the previous list through the undo toast", async () => {
    const resetSave = deferredPatch();
    const rendered = editor();
    mocks.config = configWithShownModels(["model-a", "model-b"]);
    rendered.rerender();

    act(() => {
      rendered.result.current.reset();
    });
    expect(rendered.result.current.shownModels).toEqual([]);
    expect(rendered.result.current.revision).toBe(1);
    expect(mocks.toast.show).toHaveBeenCalledTimes(1);
    expect(mocks.toast.show).toHaveBeenCalledWith(expect.anything(), {
      layout: "action",
      durationMs: 6000,
      testID: "provider-shown-reset-toast",
    });
    const toastContent = mocks.toast.show.mock.calls[0]?.[0];
    if (!React.isValidElement<ResetToastProps>(toastContent)) {
      throw new Error("Expected reset toast content");
    }

    const undoSave = deferredPatch();
    act(() => {
      toastContent.props.onUndo(toastContent.props.previous);
    });
    expect(rendered.result.current.shownModels).toEqual(["model-a", "model-b"]);
    expect(rendered.result.current.revision).toBe(2);
    expect(mocks.toast.show.mock.results[0]?.value).toHaveBeenCalledTimes(1);

    resetSave.resolve(configWithShownModels([]));
    await act(async () => {
      await Promise.resolve();
    });
    expect(rendered.result.current.shownModels).toEqual(["model-a", "model-b"]);

    mocks.config = configWithShownModels(["model-a", "model-b"]);
    undoSave.resolve(mocks.config);
    await act(async () => {
      await Promise.resolve();
    });
    rendered.rerender();
    await waitFor(() =>
      expect(rendered.result.current.shownModels).toEqual(["model-a", "model-b"]),
    );
    expect(mocks.patchConfig).toHaveBeenNthCalledWith(1, {
      providers: { [PROVIDER_ID]: { shownModels: [] } },
    });
    expect(mocks.patchConfig).toHaveBeenNthCalledWith(2, {
      providers: { [PROVIDER_ID]: { shownModels: ["model-a", "model-b"] } },
    });
  });
});
