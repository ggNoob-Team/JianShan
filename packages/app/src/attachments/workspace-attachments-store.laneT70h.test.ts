import { describe, expect, it } from "vitest";
import {
  appendWorkspaceAttachment,
  buildDraftWorkspaceAttachmentScopeKey,
  buildWorkspaceAttachmentScopeKey,
  collectWorkspaceAttachmentsForScopes,
  resetWorkspaceAttachmentsStore,
  useWorkspaceAttachmentsStore,
} from "./workspace-attachments-store";
import type { WorkspaceComposerAttachment } from "./types";

function chatHistory(id: string): WorkspaceComposerAttachment {
  return {
    kind: "chat_history",
    id,
    attachment: { type: "text", mimeType: "text/plain", title: id, text: `history:${id}` },
    source: { serverId: "server-1", agentId: "agent-1", itemCount: 2 },
  };
}

function review(key: string): WorkspaceComposerAttachment {
  return chatHistory(`review-${key}`);
}
describe("workspace attachment store lane T behavior", () => {
  it("normalizes workspace and draft scope keys without collapsing opaque IDs", () => {
    expect(
      buildWorkspaceAttachmentScopeKey({
        serverId: " server/1 ",
        workspaceId: "workspace:opaque/id",
        cwd: "/repo///",
      }),
    ).toBe("workspace-attachments:server=server%2F1:workspace=workspace%3Aopaque%2Fid");
    expect(buildWorkspaceAttachmentScopeKey({ serverId: "server", cwd: "/repo///" })).toBe(
      "workspace-attachments:server=server:cwd=%2Frepo",
    );
    expect(buildDraftWorkspaceAttachmentScopeKey(" draft/42 ")).toBe(
      "workspace-attachments:draft=draft%2F42",
    );
  });

  it("replaces same-context attachments while preserving unrelated context and order", () => {
    const first = chatHistory("history-1");
    const replacement = chatHistory("history-1");
    const other = chatHistory("history-2");
    const initial = [first, other];
    expect(appendWorkspaceAttachment(initial, replacement)).toEqual([other, replacement]);
    expect(appendWorkspaceAttachment(initial, review("draft-1"))).toEqual([
      first,
      other,
      review("draft-1"),
    ]);
  });

  it("isolates scopes, collects requested scopes in order, and clears state", () => {
    resetWorkspaceAttachmentsStore();
    const scopeA = "workspace-attachments:server=a:cwd=%2Fa";
    const scopeB = "workspace-attachments:server=b:cwd=%2Fb";
    const a = chatHistory("a");
    const b = review("b");
    const actions = useWorkspaceAttachmentsStore.getState();
    actions.addWorkspaceAttachment({ scopeKey: scopeA, attachment: a });
    actions.addWorkspaceAttachment({ scopeKey: scopeB, attachment: b });
    actions.addWorkspaceAttachment({ scopeKey: scopeA, attachment: a });
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({
      [scopeA]: [a],
      [scopeB]: [b],
    });
    expect(
      collectWorkspaceAttachmentsForScopes({
        attachmentsByScope: useWorkspaceAttachmentsStore.getState().attachmentsByScope,
        scopeKeys: [" ", scopeB, scopeA],
      }),
    ).toEqual([b, a]);
    actions.clearWorkspaceAttachments({ scopeKey: scopeA });
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({ [scopeB]: [b] });
    resetWorkspaceAttachmentsStore();
    expect(useWorkspaceAttachmentsStore.getState().attachmentsByScope).toEqual({});
  });
});
