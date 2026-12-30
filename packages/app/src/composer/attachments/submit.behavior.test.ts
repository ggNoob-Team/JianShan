import { describe, expect, it } from "vitest";
import type { ComposerAttachment } from "@/attachments/types";
import { splitComposerAttachmentsForSubmit } from "./submit";

const image: ComposerAttachment = {
  kind: "image",
  metadata: {
    id: "image-1",
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: "image-1",
    createdAt: 1,
  },
};

const file: ComposerAttachment = {
  kind: "file",
  attachment: {
    type: "uploaded_file",
    id: "file-1",
    fileName: "notes.txt",
    mimeType: "text/plain",
    size: 5,
    path: "attachments/file-1",
  },
};

const browserElement: ComposerAttachment = {
  kind: "browser_element",
  attachment: {
    url: "https://example.com",
    selector: "button.save",
    tag: "button",
    text: "Save",
    outerHTML: '<button class="save">Save</button>',
    computedStyles: {},
    boundingRect: { x: 0, y: 0, width: 80, height: 24 },
    reactSource: null,
    parentChain: [],
    children: [],
    formatted: "button.save\nSave",
    screenshot: {
      id: "screenshot-1",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "screenshot-1",
      createdAt: 2,
    },
  },
};

const changeRequest: ComposerAttachment = {
  kind: "forge_change_request",
  item: {
    kind: "change_request",
    number: 42,
    title: "Improve submit",
    url: "https://example.com/pull/42",
    forge: "github",
    state: "open",
    body: null,
    labels: [],
  },
};

describe("splitComposerAttachmentsForSubmit", () => {
  it("separates image payloads from textual, workspace, and review attachments", () => {
    expect(splitComposerAttachmentsForSubmit([image, file, browserElement, changeRequest])).toEqual(
      {
        images: [image.metadata, browserElement.attachment.screenshot],
        attachments: [
          file.attachment,
          {
            type: "text",
            mimeType: "text/plain",
            title: "Browser element · button",
            text: "button.save\nSave",
          },
          {
            type: "forge_change_request",
            mimeType: "application/paseo-forge-change-request",
            forge: "github",
            number: 42,
            title: "Improve submit",
            url: "https://example.com/pull/42",
          },
        ],
      },
    );
  });

  it("emits legacy GitHub attachment kinds only for legacy daemons", () => {
    expect(splitComposerAttachmentsForSubmit([changeRequest], { format: "legacy-github" })).toEqual(
      {
        images: [],
        attachments: [
          {
            type: "github_pr",
            mimeType: "application/github-pr",
            number: 42,
            title: "Improve submit",
            url: "https://example.com/pull/42",
          },
        ],
      },
    );
  });
});
