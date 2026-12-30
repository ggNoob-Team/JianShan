/** @vitest-environment jsdom */

import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SelectedFile } from "@/attachments/selected-file";
import { MAX_FILE_UPLOAD_BYTES } from "@getpaseo/protocol/file-upload-limits";
import { useUploadStore } from "@/stores/upload-store";
import { workspaceRef } from "@/workspace/ref";

const mocks = vi.hoisted(() => ({
  pickFiles: vi.fn(),
  toastError: vi.fn(),
  uploadFileEntry: vi.fn(),
  requestFileEntryUploadStatus: vi.fn(),
  requestDirectoryListing: vi.fn(),
  confirmDialog: vi.fn(),
  keepScreenOn: vi.fn(async () => undefined),
}));

vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, values?: { fileName?: string }) =>
        values?.fileName ? `${key}:${values.fileName}` : key,
    }),
    initReactI18next: actual.initReactI18next,
  };
});
vi.mock("@/hooks/use-file-picker", () => ({
  useFilePicker: () => ({ pickFiles: mocks.pickFiles }),
}));
vi.mock("@/hooks/use-file-explorer-actions", () => ({
  useFileExplorerActions: () => ({
    uploadFileEntry: mocks.uploadFileEntry,
    requestFileEntryUploadStatus: mocks.requestFileEntryUploadStatus,
    requestDirectoryListing: mocks.requestDirectoryListing,
  }),
}));
vi.mock("@/contexts/toast-context", () => ({
  useToast: () => ({ error: mocks.toastError }),
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: mocks.confirmDialog }));
vi.mock("@/utils/keep-screen-on", () => ({ setKeepScreenOn: mocks.keepScreenOn }));

import { useFileUpload } from "./use-file-upload";

function renderFileUploadHook(params: Parameters<typeof useFileUpload>[0]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => useFileUpload(params), {
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

function selectedFile(
  fileName: string,
  size: number,
  close = vi.fn(async () => undefined),
): SelectedFile {
  return {
    fileName,
    mimeType: "text/plain",
    size,
    readChunk: vi.fn(async () => new Uint8Array([1])),
    close,
  };
}

async function flushQueue(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal("crypto", { randomUUID: vi.fn(() => "upload-1") });
  useUploadStore.setState({ uploads: new Map(), pending: [], activeId: null });
  mocks.pickFiles.mockReset().mockResolvedValue(null);
  mocks.toastError.mockReset();
  mocks.uploadFileEntry.mockReset().mockResolvedValue({ success: true });
  mocks.requestFileEntryUploadStatus.mockReset().mockResolvedValue({ receivedBytes: 0 });
  mocks.requestDirectoryListing.mockReset().mockResolvedValue(null);
  mocks.confirmDialog.mockReset().mockResolvedValue(false);
  mocks.keepScreenOn.mockClear();
});

describe("useFileUpload behavior", () => {
  test("returns zero without creating queue state when the picker is cancelled", async () => {
    const { result } = renderFileUploadHook({
      workspace: workspaceRef("server-1", "workspace-1"),
      workspaceRoot: "/repo",
      canResume: true,
    });

    await act(async () => {
      await expect(result.current.uploadFiles("src")).resolves.toBe(0);
    });

    expect(useUploadStore.getState().uploads.size).toBe(0);
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  test("closes every selected file and reports the first oversized file without queueing", async () => {
    const firstClose = vi.fn(async () => undefined);
    const secondClose = vi.fn(async () => undefined);
    const first = selectedFile("small.txt", 10, firstClose);
    const oversized = selectedFile("huge.txt", MAX_FILE_UPLOAD_BYTES + 1, secondClose);
    mocks.pickFiles.mockResolvedValue([first, oversized]);
    const { result } = renderFileUploadHook({
      workspace: workspaceRef("server-1", "workspace-1"),
      workspaceRoot: "/repo",
      canResume: false,
    });

    await act(async () => {
      await expect(result.current.uploadFiles(".")).resolves.toBe(0);
    });

    expect(firstClose).toHaveBeenCalledOnce();
    expect(secondClose).toHaveBeenCalledOnce();
    expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining("huge.txt"));
    expect(useUploadStore.getState().uploads.size).toBe(0);
  });

  test("queues a file, streams it through the runner, refreshes the directory, and allows dismissal", async () => {
    const file = selectedFile("note.txt", 3);
    mocks.pickFiles.mockResolvedValue([file]);
    mocks.uploadFileEntry.mockImplementation(
      async (input: { onProgress?: (bytes: number) => void }) => {
        input.onProgress?.(3);
        return { success: true };
      },
    );
    const { result } = renderFileUploadHook({
      workspace: workspaceRef("server-1", "workspace-1"),
      workspaceRoot: "/repo",
      canResume: true,
    });

    let queued = 0;
    await act(async () => {
      queued = await result.current.uploadFiles("src");
      await flushQueue();
    });

    expect(queued).toBe(1);
    expect(mocks.uploadFileEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        parentPath: "src",
        fileName: "note.txt",
        uploadId: expect.any(String),
        offset: 0,
        overwrite: false,
        source: file,
      }),
    );
    expect(mocks.requestDirectoryListing).toHaveBeenCalledWith("src", {
      recordHistory: false,
      setCurrentPath: false,
    });
    expect(file.close).toHaveBeenCalled();

    const id = [...useUploadStore.getState().uploads.keys()][0];
    expect(id).toBe("upload-1");
    act(() => result.current.dismissUpload(id));
    expect(useUploadStore.getState().uploads.has(id)).toBe(false);
  });

  test("retries an overwrite conflict from the daemon's received offset", async () => {
    const file = selectedFile("note.txt", 8);
    mocks.pickFiles.mockResolvedValue([file]);
    mocks.confirmDialog.mockResolvedValue(true);
    mocks.requestFileEntryUploadStatus.mockResolvedValue({ receivedBytes: 5 });
    let attempts = 0;
    mocks.uploadFileEntry.mockImplementation(async () => {
      attempts += 1;
      return attempts === 1
        ? { success: false, alreadyExists: true, error: "already exists" }
        : { success: true };
    });
    const { result } = renderFileUploadHook({
      workspace: workspaceRef("server-1", "workspace-1"),
      workspaceRoot: "/repo",
      canResume: true,
    });

    await act(async () => {
      await result.current.uploadFiles("src");
      await flushQueue();
    });

    expect(mocks.confirmDialog).toHaveBeenCalledOnce();
    expect(mocks.requestFileEntryUploadStatus).toHaveBeenCalledWith({
      parentPath: "src",
      fileName: "note.txt",
      uploadId: expect.any(String),
    });
    expect(mocks.uploadFileEntry).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ overwrite: true, offset: 5, source: file }),
    );
  });
});
