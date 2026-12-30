/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useCreateFlowStore } from "@/stores/create-flow-store";
import { useDraftAgentCreateFlow } from "./create-flow";

describe("useDraftAgentCreateFlow upstream Wave237 behavior", () => {
  beforeEach(() => {
    useCreateFlowStore.setState({ pendingByDraftId: {} });
  });

  it("creates a draft, records the pending attempt, and marks it sent after an agent id arrives", async () => {
    const onCreateStart = vi.fn();
    const onBeforeSubmit = vi.fn();
    const onCreateSuccess = vi.fn();
    const createRequest = vi.fn(async ({ text, cwd }: { text: string; cwd: string }) => ({
      agentId: "agent-created",
      result: { text, cwd },
    }));
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-success",
        getPendingServerId: () => "server-one",
        buildDraftAgent: (attempt) => ({ preview: attempt.text }),
        onBeforeSubmit,
        onCreateStart,
        createRequest,
        onCreateSuccess,
      }),
    );

    await act(async () => {
      await result.current.handleCreateFromInput({
        text: "  inspect the repo  ",
        attachments: [],
        cwd: "/repo",
      });
    });

    expect(onCreateStart).toHaveBeenCalledTimes(1);
    expect(onBeforeSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "inspect the repo",
        cwd: "/repo",
        attempt: expect.objectContaining({
          clientMessageId: "draft-success:initial-message",
          text: "inspect the repo",
        }),
      }),
    );
    expect(createRequest).toHaveBeenCalledWith(
      expect.objectContaining({ text: "inspect the repo", cwd: "/repo" }),
    );
    expect(onCreateSuccess).toHaveBeenCalledWith({
      result: { text: "inspect the repo", cwd: "/repo" },
      attempt: expect.objectContaining({
        clientMessageId: "draft-success:initial-message",
        text: "inspect the repo",
      }),
    });
    expect(useCreateFlowStore.getState().pendingByDraftId["draft-success"]).toMatchObject({
      serverId: "server-one",
      agentId: "agent-created",
      lifecycle: "sent",
      text: "inspect the repo",
    });
    expect(result.current.isSubmitting).toBe(true);
    expect(result.current.draftAgent).toEqual({ preview: "inspect the repo" });
  });

  it("abandons a failed create, reports the same error, and exposes it after remount", async () => {
    const onCreateError = vi.fn();
    const createRequest = vi.fn(async () => {
      throw new Error("provider unavailable");
    });
    const options = {
      draftId: "draft-failure",
      getPendingServerId: () => "server-one",
      buildDraftAgent: (attempt: { text: string }) => ({ text: attempt.text }),
      createRequest,
      onCreateSuccess: () => undefined,
      onCreateError,
    };
    const { result, unmount } = renderHook(() => useDraftAgentCreateFlow(options));

    await act(async () => {
      await expect(
        result.current.handleCreateFromInput({ text: "start", attachments: [], cwd: "/repo" }),
      ).rejects.toThrow("provider unavailable");
    });

    expect(onCreateError).toHaveBeenCalledWith(new Error("provider unavailable"));
    expect(result.current.isSubmitting).toBe(false);
    expect(result.current.formErrorMessage).toBe("provider unavailable");
    expect(useCreateFlowStore.getState().pendingByDraftId["draft-failure"]).toMatchObject({
      lifecycle: "abandoned",
      errorMessage: "provider unavailable",
    });

    unmount();
    const remounted = renderHook(() => useDraftAgentCreateFlow(options));
    expect(remounted.result.current.formErrorMessage).toBe("provider unavailable");
    expect(remounted.result.current.isSubmitting).toBe(false);
  });

  it("rejects a create without a selected host before creating or leaving pending state", async () => {
    const createRequest = vi.fn(async () => ({ agentId: "never", result: null }));
    const onCreateError = vi.fn();
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-no-host",
        getPendingServerId: () => null,
        buildDraftAgent: () => ({ ready: true }),
        createRequest,
        onCreateSuccess: () => undefined,
        onCreateError,
      }),
    );

    await act(async () => {
      await expect(
        result.current.handleCreateFromInput({ text: "hello", attachments: [], cwd: "/repo" }),
      ).rejects.toThrow("composer.errors.noHostSelected");
    });

    expect(createRequest).not.toHaveBeenCalled();
    expect(onCreateError).not.toHaveBeenCalled();
    expect(result.current.formErrorMessage).toBe("composer.errors.noHostSelected");
    expect(useCreateFlowStore.getState().pendingByDraftId["draft-no-host"]).toBeUndefined();
  });

  it("runs validation on trimmed text and blocks creation with the validator message", async () => {
    const validateBeforeSubmit = vi.fn(() => "Worktree is required");
    const createRequest = vi.fn(async () => ({ agentId: "never", result: null }));
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-validation",
        getPendingServerId: () => "server-one",
        buildDraftAgent: () => ({ ready: true }),
        validateBeforeSubmit,
        createRequest,
        onCreateSuccess: () => undefined,
      }),
    );

    await act(async () => {
      await expect(
        result.current.handleCreateFromInput({ text: "  prompt  ", attachments: [], cwd: "/repo" }),
      ).rejects.toThrow("Worktree is required");
    });

    expect(validateBeforeSubmit).toHaveBeenCalledWith({
      text: "prompt",
      attachments: [],
      cwd: "/repo",
    });
    expect(createRequest).not.toHaveBeenCalled();
    expect(result.current.formErrorMessage).toBe("Worktree is required");
  });

  it("allows the same draft id on a different server while blocking the matching active flow", async () => {
    const createRequest = vi.fn(async () => ({ agentId: null, result: { ok: true } }));
    useCreateFlowStore.getState().setPending({
      draftId: "shared-draft",
      serverId: "server-one",
      agentId: null,
      clientMessageId: "old-message",
      text: "old",
      timestamp: 1,
    });
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "shared-draft",
        getPendingServerId: () => "server-two",
        buildDraftAgent: (attempt) => ({ text: attempt.text }),
        createRequest,
        onCreateSuccess: () => undefined,
      }),
    );

    await act(async () => {
      await result.current.handleCreateFromInput({
        text: "new server prompt",
        attachments: [],
        cwd: "/other-repo",
      });
    });

    expect(createRequest).toHaveBeenCalledTimes(1);
    expect(useCreateFlowStore.getState().pendingByDraftId["shared-draft"]).toMatchObject({
      serverId: "server-two",
      lifecycle: "active",
      text: "new server prompt",
    });
  });

  it("rejects a second submission while the first request is still active", async () => {
    let release: () => void = () => undefined;
    const request = new Promise<{ agentId: null; result: { ok: true } }>((resolve) => {
      release = () => resolve({ agentId: null, result: { ok: true } });
    });
    const createRequest = vi.fn(async () => request);
    const { result } = renderHook(() =>
      useDraftAgentCreateFlow({
        draftId: "draft-duplicate",
        getPendingServerId: () => "server-one",
        buildDraftAgent: (attempt) => ({ text: attempt.text }),
        createRequest,
        onCreateSuccess: () => undefined,
      }),
    );

    let first: Promise<unknown> | undefined;
    await act(async () => {
      first = result.current.handleCreateFromInput({
        text: "first",
        attachments: [],
        cwd: "/repo",
      });
      await Promise.resolve();
    });
    expect(result.current.isSubmitting).toBe(true);

    await act(async () => {
      await expect(
        result.current.handleCreateFromInput({ text: "second", attachments: [], cwd: "/repo" }),
      ).rejects.toThrow("composer.errors.alreadyLoading");
    });
    expect(createRequest).toHaveBeenCalledTimes(1);

    await act(async () => {
      release();
      await first;
    });
    expect(result.current.isSubmitting).toBe(true);
  });
});
