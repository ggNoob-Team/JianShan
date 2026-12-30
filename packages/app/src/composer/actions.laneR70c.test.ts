import { describe, expect, it, vi } from "vitest";
import type { ComposerAttachment } from "@/attachments/types";
import { enqueueComposerAgentMessage, openComposerAttachment } from "./actions";

describe("composer send and attachment recovery", () => {
  it("trims queued text and surfaces the transport failure without hiding the attempted send", async () => {
    const sendAgentMessage = vi.fn(async () => {
      throw new Error("transport closed");
    });
    const client: Parameters<typeof enqueueComposerAgentMessage>[0]["client"] = {
      sendAgentMessage,
      uploadFile: vi.fn(),
      getLastServerInfoMessage: () => null,
    };

    await expect(
      enqueueComposerAgentMessage({
        client,
        agentId: "agent-1",
        text: "  retry me  ",
        attachments: [],
        messageId: "message-1",
      }),
    ).rejects.toThrow("transport closed");
    expect(sendAgentMessage).toHaveBeenCalledExactlyOnceWith("agent-1", "retry me", {
      messageId: "message-1",
      activeTurnBehavior: "queue",
      attachments: [],
    });
  });

  it("does not open file attachments through workspace or external navigation", () => {
    const setLightboxMetadata = vi.fn();
    const openWorkspaceAttachment = vi.fn(() => true);
    const openExternalUrl = vi.fn();
    const attachment = {
      kind: "workspace_file",
      path: "src/app.ts",
      selection: { kind: "whole_file" },
    } satisfies ComposerAttachment;

    openComposerAttachment({
      attachment,
      setLightboxMetadata,
      openWorkspaceAttachment,
      openExternalUrl,
    });

    expect(setLightboxMetadata).not.toHaveBeenCalled();
    expect(openWorkspaceAttachment).not.toHaveBeenCalled();
    expect(openExternalUrl).not.toHaveBeenCalled();
  });
});
