import { describe, expect, it } from "vitest";
import {
  getFileExtensionFromName,
  fileUriToPath,
  localFileSourceToPath,
  parseDataUrl,
  parseImageDataUrl,
  pathToFileUri,
  createImageSourceCacheKey,
  createPreviewAttachmentId,
  getFileNameFromPath,
  normalizeMimeType,
} from "./utils";
import {
  getFileExtension,
  getFileTypeLabel,
  getMimeTypeFromPath,
  isRasterImageFile,
  resolveRasterImageMimeType,
} from "./file-types";
import { retainAttachmentForGarbageCollection, collectRetainedAttachmentIds } from "./gc-retention";
import {
  appendWorkspaceFileAttachment,
  createWorkspaceFileAttachment,
  getWorkspaceFileAttachmentKey,
  getWorkspaceFileAttachmentSubtitle,
  isWorkspaceFileComposerAttachment,
  workspaceFileAttachmentToAgentAttachment,
} from "./workspace-file";

describe("attachment storage media behavior", () => {
  it("parses base64 data URLs and rejects non-base64 payloads", () => {
    expect(parseDataUrl(" data:image/png; charset=utf-8;BASE64, aGk= ")).toEqual({
      mimeType: "image/png",
      base64: "aGk=",
    });
    expect(() => parseDataUrl("data:text/plain,hello")).toThrow(
      "Attachment data URL is not base64 encoded.",
    );
    expect(() => parseDataUrl("data:image/png;base64,")).toThrow(
      "Malformed data URL for attachment.",
    );
  });

  it("normalizes image cache identity without changing non-image sources", () => {
    const parsed = parseImageDataUrl("data:image/png;base64,aGk=");
    expect(parsed).toEqual({
      mimeType: "image/png",
      base64: "aGk=",
      cacheKey: createImageSourceCacheKey("data:image/png;base64,aGk="),
    });
    expect(createImageSourceCacheKey("blob:https://example.test/id")).toBe(
      "blob:https://example.test/id",
    );
    expect(parseImageDataUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
  });

  it("creates stable preview IDs from metadata and distinguishes content keys", () => {
    const input = {
      mimeType: "image/png",
      path: " /tmp/screenshot.png ",
      size: 12,
      modifiedAt: " 2026-12-28T00:00:00Z ",
      contentLength: 12,
    };
    const first = createPreviewAttachmentId(input);
    expect(first).toBe(createPreviewAttachmentId(input));
    expect(first).toMatch(/^preview_12_[a-z0-9]+$/);
    expect(createPreviewAttachmentId({ ...input, contentKey: "version-2" })).not.toBe(first);
    expect(createPreviewAttachmentId({ mimeType: "text/plain" })).toMatch(
      /^preview_unknown_[a-z0-9]+$/,
    );
  });

  it("normalizes local file paths across URI, UNC, and markdown encodings", () => {
    expect(pathToFileUri("/tmp/a b.txt")).toBe("file:///tmp/a b.txt");
    expect(pathToFileUri("C:\\Users\\Ada\\notes.md")).toBe("file:///C:/Users/Ada/notes.md");
    expect(pathToFileUri("\\\\server\\share\\notes.md")).toBe("file://server/share/notes.md");
    expect(fileUriToPath("file:///tmp/a%20b.txt")).toBe("/tmp/a b.txt");
    expect(fileUriToPath("file://server/share/notes.md")).toBe("\\\\server\\share\\notes.md");
    expect(localFileSourceToPath("C:%5CUsers%5CAda%5Cnotes.md", { decodeHref: true })).toBe(
      "C:/Users/Ada/notes.md",
    );
    expect(localFileSourceToPath("https://example.test/file.txt")).toBe(
      "https://example.test/file.txt",
    );
  });

  it("identifies filenames and raster MIME types at the attachment boundary", () => {
    expect(normalizeMimeType("  ")).toBe("image/jpeg");
    expect(getFileNameFromPath(" C:\\Users\\Ada\\notes.md/ ")).toBe("notes.md");
    expect(getFileExtensionFromName(".env")).toBe("");
    expect(getFileExtensionFromName("report.TXT")).toBe(".TXT");
    expect(getFileExtension("photo.JPG?download=1")).toBe(".jpg");
    expect(getFileTypeLabel("archive.tar.gz")).toBe("GZ");
    expect(getMimeTypeFromPath("photo.webp")).toBe("image/webp");
    expect(resolveRasterImageMimeType({ mimeType: "image/jpg" })).toBe("image/jpeg");
    expect(isRasterImageFile(new File(["x"], "photo.png", { type: "" }))).toBe(true);
  });

  it("retains an attachment until every release, while duplicate releases are harmless", () => {
    const releaseA = retainAttachmentForGarbageCollection("att_media70");
    const releaseB = retainAttachmentForGarbageCollection("att_media70");
    expect([...collectRetainedAttachmentIds()]).toEqual(["att_media70"]);
    releaseA();
    releaseA();
    expect([...collectRetainedAttachmentIds()]).toEqual(["att_media70"]);
    releaseB();
    expect([...collectRetainedAttachmentIds()]).toEqual([]);
  });

  it("deduplicates workspace file selections and renders line ranges for submission", () => {
    const selected = createWorkspaceFileAttachment({
      path: " ./src/index.ts ",
      selection: { kind: "line_range", startLine: 4, endLine: 9 },
    });
    const same = createWorkspaceFileAttachment({
      path: "src/index.ts",
      selection: { kind: "line_range", startLine: 4, endLine: 9 },
    });
    expect(isWorkspaceFileComposerAttachment(selected)).toBe(true);
    expect(
      isWorkspaceFileComposerAttachment({
        ...selected,
        selection: { kind: "line_range", startLine: 0, endLine: 1 },
      }),
    ).toBe(false);
    expect(getWorkspaceFileAttachmentKey(selected)).toBe("src/index.ts:line_range:4-9");
    expect(getWorkspaceFileAttachmentSubtitle(selected)).toBe("src/index.ts · 4-9");
    const current = [selected];
    expect(appendWorkspaceFileAttachment(current, same)).toBe(current);
    expect(workspaceFileAttachmentToAgentAttachment(selected)).toEqual({
      type: "text",
      mimeType: "text/plain",
      title: "index.ts",
      text: "Workspace file: src/index.ts\nLines: 4-9",
    });
  });
});
