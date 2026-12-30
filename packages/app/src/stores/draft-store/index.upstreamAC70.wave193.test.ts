import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useDraftStore } from "./index";

const FIRST_DRAFT = "host-a:workspace-a";
const SECOND_DRAFT = "host-b:workspace-b";

function resetStore(): void {
  useDraftStore.setState({
    drafts: {},
    createModalDraft: null,
    attachmentFocusRequestByDraftKey: {},
    textReplacementRequestByDraftKey: {},
    metadataByDraftKey: {},
  });
}

describe("draft store upstream AC70 wave193", () => {
  beforeEach(resetStore);
  afterEach(resetStore);

  it("keeps draft text and lifecycle isolated while switching between sessions", () => {
    const store = useDraftStore.getState();
    store.saveDraftInput({ draftKey: FIRST_DRAFT, draft: { text: "first", attachments: [] } });
    store.saveDraftInput({ draftKey: SECOND_DRAFT, draft: { text: "second", attachments: [] } });

    store.editDraftText({ draftKey: FIRST_DRAFT, text: "first edited" });
    store.markDraftLifecycle({ draftKey: SECOND_DRAFT, lifecycle: "sent" });

    expect(useDraftStore.getState().getDraftInput(FIRST_DRAFT)).toEqual({
      text: "first edited",
      attachments: [],
    });
    expect(useDraftStore.getState().getDraftInput(SECOND_DRAFT)).toBeUndefined();
    expect(useDraftStore.getState().drafts[SECOND_DRAFT]?.lifecycle).toBe("sent");
    expect(useDraftStore.getState().drafts[FIRST_DRAFT]?.lifecycle).toBe("active");
  });

  it("preserves metadata and replacement signals independently from draft text", () => {
    const store = useDraftStore.getState();
    store.saveDraftInput({ draftKey: FIRST_DRAFT, draft: { text: "prompt", attachments: [] } });
    store.patchDraftMetadata({
      draftKey: FIRST_DRAFT,
      patch: { provider: "codex", mode: "review" },
    });
    store.replaceDraftText({ draftKey: FIRST_DRAFT, text: "generated prompt" });

    expect(useDraftStore.getState().getDraftInput(FIRST_DRAFT)).toEqual({
      text: "generated prompt",
      attachments: [],
    });
    expect(useDraftStore.getState().metadataByDraftKey[FIRST_DRAFT]).toEqual({
      provider: "codex",
      mode: "review",
    });
    expect(useDraftStore.getState().textReplacementRequestByDraftKey[FIRST_DRAFT]).toBe(1);

    store.clearDraftMetadata({ draftKey: FIRST_DRAFT });
    expect(useDraftStore.getState().metadataByDraftKey[FIRST_DRAFT]).toBeUndefined();
    expect(useDraftStore.getState().getDraftInput(FIRST_DRAFT)?.text).toBe("generated prompt");
  });

  it("keeps the create-modal draft separate and clears it without touching workspace drafts", () => {
    const store = useDraftStore.getState();
    store.saveDraftInput({ draftKey: FIRST_DRAFT, draft: { text: "workspace", attachments: [] } });
    store.saveCreateModalDraft({ text: "new workspace", attachments: [] });

    expect(store.getCreateModalDraft()).toEqual({ text: "new workspace", attachments: [] });
    expect(store.getDraftInput(FIRST_DRAFT)).toEqual({ text: "workspace", attachments: [] });

    store.saveCreateModalDraft(null);
    expect(store.getCreateModalDraft()).toBeNull();
    expect(store.getDraftInput(FIRST_DRAFT)).toEqual({ text: "workspace", attachments: [] });
  });

  it("clears a submitted draft and keeps the other session draft available", () => {
    const store = useDraftStore.getState();
    store.saveDraftInput({ draftKey: FIRST_DRAFT, draft: { text: "keep", attachments: [] } });
    store.saveDraftInput({ draftKey: SECOND_DRAFT, draft: { text: "submit", attachments: [] } });
    store.markDraftLifecycle({ draftKey: SECOND_DRAFT, lifecycle: "sent" });
    store.clearDraftInput({ draftKey: SECOND_DRAFT });

    expect(store.getDraftInput(SECOND_DRAFT)).toBeUndefined();
    expect(useDraftStore.getState().getDraftInput(FIRST_DRAFT)).toEqual({
      text: "keep",
      attachments: [],
    });
  });
});
