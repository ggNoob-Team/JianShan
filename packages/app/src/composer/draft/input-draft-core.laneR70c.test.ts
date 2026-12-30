import { describe, expect, it } from "vitest";
import type { UserComposerAttachment } from "@/attachments/types";
import { areAttachmentsEqual, hasDraftContent, resolveDraftKey } from "./input-draft-core";

const image = (id: string): UserComposerAttachment => ({
  kind: "image",
  metadata: {
    id,
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: id,
    createdAt: 1,
  },
});

describe("draft input core identity and content", () => {
  it("resolves a dynamic draft key against the currently selected host", () => {
    expect(
      resolveDraftKey({
        draftKey: ({ selectedServerId }) => `draft:${selectedServerId ?? "none"}`,
        selectedServerId: "host-2",
      }),
    ).toBe("draft:host-2");
    expect(resolveDraftKey({ draftKey: "draft:fixed", selectedServerId: null })).toBe(
      "draft:fixed",
    );
  });

  it("treats text and attachments as independent sources of draft content", () => {
    expect(hasDraftContent({ text: "", attachments: [] })).toBe(false);
    expect(hasDraftContent({ text: "draft", attachments: [] })).toBe(true);
    expect(hasDraftContent({ text: "", attachments: [image("one")] })).toBe(true);
  });

  it("compares attachment order and persisted metadata, not only attachment count", () => {
    expect(areAttachmentsEqual({ left: [image("one")], right: [image("one")] })).toBe(true);
    expect(areAttachmentsEqual({ left: [image("one")], right: [image("two")] })).toBe(false);
    expect(
      areAttachmentsEqual({
        left: [image("one"), image("two")],
        right: [image("two"), image("one")],
      }),
    ).toBe(false);
    expect(areAttachmentsEqual({ left: [image("one")], right: [] })).toBe(false);
  });
});
