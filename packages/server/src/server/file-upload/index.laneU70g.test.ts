import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@getpaseo/protocol/binary-frames/index";
import { FileUploadStore, fileEntryUploadTempPath } from "./index.js";
import type { FileEntryUploadRequest, FileUploadRequest } from "../messages.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) removeTempDirSync(root);
});

function directory(prefix: string): string {
  const root = createTempDirSync(prefix);
  roots.push(root);
  return root;
}

function encodeFrame(input: FileTransferFrame): FileTransferFrame {
  const decoded = decodeFileTransferFrame(encodeFileTransferFrame(input));
  if (!decoded) throw new Error("Expected an encoded file transfer frame");
  return decoded;
}

function begin(requestId: string, fileName = "notes.txt", size = 11): FileTransferFrame {
  return encodeFrame({
    opcode: FileTransferOpcode.FileBegin,
    requestId,
    metadata: {
      mime: "text/plain",
      size,
      encoding: "binary",
      modifiedAt: "2026-12-28T00:00:00.000Z",
      fileName,
    },
    payload: new Uint8Array(),
  });
}

function chunk(requestId: string, text: string): FileTransferFrame {
  return encodeFrame({
    opcode: FileTransferOpcode.FileChunk,
    requestId,
    payload: new TextEncoder().encode(text),
  });
}

function end(requestId: string): FileTransferFrame {
  return encodeFrame({ opcode: FileTransferOpcode.FileEnd, requestId, payload: new Uint8Array() });
}

function uploadRequest(requestId: string): FileUploadRequest {
  return {
    type: "file.upload.request",
    fileName: "notes.txt",
    mimeType: "text/plain",
    size: 11,
    modifiedAt: "2026-12-28T00:00:00.000Z",
    requestId,
  };
}

function workspaceRequest(
  requestId: string,
  overrides?: Partial<FileEntryUploadRequest>,
): FileEntryUploadRequest {
  return {
    type: "fs.entry.upload.request",
    cwd: "/workspace",
    parentPath: ".",
    fileName: "notes.txt",
    size: 11,
    requestId,
    ...overrides,
  };
}

describe("FileUploadStore lane U70g", () => {
  test("cancels an attachment upload, reports cancellation, and removes partial artifacts", async () => {
    const paseoHome = directory("paseo-upload-cancel-");
    const uploads = new FileUploadStore({ paseoHome });
    const source = {};
    const outcomes: Array<{ status: string }> = [];
    const cancel = uploads.beginUpload(uploadRequest("req-cancel"), source, (outcome) => {
      outcomes.push(outcome);
    });

    await uploads.receiveFrame(begin("req-cancel"), source);
    await uploads.receiveFrame(chunk("req-cancel", "partial"), source);
    const uploadRoot = join(paseoHome, "uploads");
    expect(readdirSync(uploadRoot)).toHaveLength(1);

    await cancel();

    expect(outcomes).toEqual([{ status: "cancelled" }]);
    expect(readdirSync(uploadRoot)).toEqual([]);
    await expect(uploads.receiveFrame(end("req-cancel"), source)).resolves.toBeNull();
  });

  test("replacing a request cancels only the same source session before the replacement completes", async () => {
    const paseoHome = directory("paseo-upload-replace-session-");
    const uploads = new FileUploadStore({ paseoHome });
    const source = {};
    const outcomes: Array<{ status: string; fileName?: string }> = [];

    uploads.beginUpload(uploadRequest("req-same"), source, (outcome) => {
      outcomes.push(outcome);
    });
    uploads.beginUpload(uploadRequest("req-same"), source, (outcome) => {
      outcomes.push(outcome);
    });

    await expect(uploads.receiveFrame(begin("req-same"), source)).resolves.toBeNull();
    await uploads.receiveFrame(chunk("req-same", "hello world"), source);
    const completed = await uploads.receiveFrame(end("req-same"), source);
    expect(completed?.status).toBe("completed");
    if (completed?.status !== "completed") return;
    expect(completed.fileName).toBe("notes.txt");
    expect(outcomes).toEqual([{ status: "cancelled" }, completed]);
  });

  test("rejects an invalid workspace upload id and preserves a mismatched resumable offset for retry", async () => {
    const cwd = directory("paseo-upload-offset-");
    expect(() =>
      fileEntryUploadTempPath({ directory: cwd, fileName: "notes.txt", uploadId: "bad/id" }),
    ).toThrow("Invalid upload id.");

    const uploads = new FileUploadStore({ paseoHome: directory("paseo-upload-offset-home-") });
    const source = {};
    const uploadId = "upload_resume_lane_u70g";
    const tempPath = fileEntryUploadTempPath({ directory: cwd, fileName: "notes.txt", uploadId });
    writeFileSync(tempPath, "hello ");

    uploads.beginFileEntryUpload(workspaceRequest("req-offset", { uploadId, offset: 5 }), {
      source,
      resolveDirectory: async () => cwd,
      finished: () => undefined,
    });
    await expect(uploads.receiveFrame(begin("req-offset"), source)).resolves.toEqual({
      status: "failed",
      error: "Upload session is out of date. Refresh the upload status and try again.",
      alreadyExists: false,
    });
    expect(existsSync(tempPath)).toBe(true);
    expect(readFileSync(tempPath, "utf8")).toBe("hello ");
  });
});
