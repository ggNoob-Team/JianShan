import { beforeEach, describe, expect, it } from "vitest";
import { defaultHostAppearance } from "@/hosts/appearance";
import {
  MAX_SESSION_DOWNLOAD_BYTES,
  useDownloadStore,
  type Download,
  type DownloadedBytes,
} from "@/stores/download-store";
import type { HostProfile, RelayHostConnection } from "@/types/host-connection";

type StartDownloadParams = Parameters<
  ReturnType<typeof useDownloadStore.getState>["startDownload"]
>[0];

type TokenResponse = Awaited<ReturnType<StartDownloadParams["requestFileDownloadToken"]>>;
type FileReadResult = Awaited<ReturnType<StartDownloadParams["readFile"]>>;

const FILE_BYTES = new TextEncoder().encode("offline report contents");
const FILE_PATH = "reports/offline-report.csv";
const FILE_NAME = "offline-report.csv";
const MIME_TYPE = "text/csv";

const relayConnection: RelayHostConnection = {
  id: "relay:offline.test:443",
  type: "relay",
  relayEndpoint: "offline.test:443",
  daemonPublicKeyB64: "b2ZmbGluZS1rZXk=",
};

function profile(): HostProfile {
  return {
    serverId: "server-offline",
    label: "Offline test host",
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [relayConnection],
    preferredConnectionId: relayConnection.id,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function deferred<T>() {
  let resolvePromise: (value: T) => void = () => {
    throw new Error("Deferred promise was resolved before initialization.");
  };
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: (value: T) => resolvePromise(value) };
}

function getActiveId(): string {
  const id = useDownloadStore.getState().activeDownloadId;
  if (id === null) {
    throw new Error("Expected an active download.");
  }
  return id;
}

function getDownload(id: string): Download {
  const download = useDownloadStore.getState().downloads.get(id);
  if (!download) {
    throw new Error(`Expected download ${id} to exist.`);
  }
  return download;
}

interface StartOverrides {
  requestFileDownloadToken?: StartDownloadParams["requestFileDownloadToken"];
  readFile?: StartDownloadParams["readFile"];
  saveFile?: StartDownloadParams["saveFile"];
}

function createStartParams(overrides: StartOverrides = {}): StartDownloadParams {
  const response: TokenResponse = {
    token: "offline-token",
    fileName: FILE_NAME,
    mimeType: MIME_TYPE,
    size: FILE_BYTES.byteLength,
    error: null,
  };
  const readResult: FileReadResult = {
    bytes: FILE_BYTES,
    size: FILE_BYTES.byteLength,
  };
  const saveFile = async (_file: DownloadedBytes): Promise<string | null> => null;
  const params: StartDownloadParams = {
    serverId: "server-offline",
    scopeId: "workspace-offline",
    fileName: FILE_NAME,
    path: FILE_PATH,
    daemonProfile: profile(),
    activeConnectionId: relayConnection.id,
    requestFileDownloadToken: async () => response,
    readFile: async () => readResult,
    saveFile,
  };

  if (overrides.requestFileDownloadToken) {
    params.requestFileDownloadToken = overrides.requestFileDownloadToken;
  }
  if (overrides.readFile) {
    params.readFile = overrides.readFile;
  }
  if (overrides.saveFile) {
    params.saveFile = overrides.saveFile;
  }
  return params;
}

describe("download store offline lifecycle", () => {
  beforeEach(() => {
    useDownloadStore.setState({ downloads: new Map(), activeDownloadId: null });
  });

  it("keeps an offline transfer pending, records progress, saves bytes, and completes", async () => {
    const token = deferred<TokenResponse>();
    const read = deferred<FileReadResult>();
    const tokenPaths: string[] = [];
    const readRequests: Array<{ path: string; maxBytes: number }> = [];
    const savedFiles: DownloadedBytes[] = [];
    const run = useDownloadStore.getState().startDownload(
      createStartParams({
        requestFileDownloadToken: async (path) => {
          tokenPaths.push(path);
          return token.promise;
        },
        readFile: async (path, maxBytes) => {
          readRequests.push({ path, maxBytes });
          return read.promise;
        },
        saveFile: async (file) => {
          savedFiles.push(file);
          return null;
        },
      }),
    );

    const id = getActiveId();
    expect(getDownload(id)).toMatchObject({
      id,
      serverId: "server-offline",
      scopeId: "workspace-offline",
      fileName: FILE_NAME,
      status: "downloading",
    });

    const progress = {
      percent: 0.5,
      bytesWritten: 12,
      totalBytes: 24,
      speed: 6,
      eta: 2,
    };
    useDownloadStore.getState().updateProgress(id, progress);
    expect(getDownload(id)).toMatchObject({ status: "downloading", progress });

    token.resolve({
      token: "offline-token",
      fileName: "resolved-report.csv",
      mimeType: MIME_TYPE,
      size: FILE_BYTES.byteLength,
      error: null,
    });
    read.resolve({ bytes: FILE_BYTES, size: FILE_BYTES.byteLength });
    await run;

    expect(tokenPaths).toEqual([FILE_PATH]);
    expect(readRequests).toEqual([{ path: FILE_PATH, maxBytes: MAX_SESSION_DOWNLOAD_BYTES }]);
    expect(savedFiles).toEqual([
      { bytes: FILE_BYTES, fileName: "resolved-report.csv", mimeType: MIME_TYPE },
    ]);
    expect(getDownload(id)).toMatchObject({
      id,
      fileName: FILE_NAME,
      status: "complete",
      progress,
    });
  });

  it("keeps a failed offline attempt and recovers on a new retry", async () => {
    const failedTokenPaths: string[] = [];
    const failedIdPromise = useDownloadStore.getState().startDownload(
      createStartParams({
        requestFileDownloadToken: async (path) => {
          failedTokenPaths.push(path);
          return {
            token: null,
            fileName: null,
            mimeType: null,
            size: null,
            error: "Host is offline",
          };
        },
      }),
    );
    await failedIdPromise;
    const failedId = getActiveId();

    expect(failedTokenPaths).toEqual([FILE_PATH]);
    expect(getDownload(failedId)).toMatchObject({
      id: failedId,
      status: "error",
      message: "Host is offline",
    });

    const savedFiles: DownloadedBytes[] = [];
    const retryRun = useDownloadStore.getState().startDownload(
      createStartParams({
        saveFile: async (file) => {
          savedFiles.push(file);
          return null;
        },
      }),
    );
    const retryId = getActiveId();
    await retryRun;

    expect(retryId).not.toBe(failedId);
    expect(getDownload(failedId)).toMatchObject({ status: "error", message: "Host is offline" });
    expect(getDownload(retryId)).toMatchObject({
      id: retryId,
      status: "complete",
      fileName: FILE_NAME,
    });
    expect(savedFiles).toEqual([{ bytes: FILE_BYTES, fileName: FILE_NAME, mimeType: MIME_TYPE }]);
  });

  it("rejects a stale completion after the download was removed", async () => {
    const token = deferred<TokenResponse>();
    const read = deferred<FileReadResult>();
    const savedFiles: DownloadedBytes[] = [];
    const run = useDownloadStore.getState().startDownload(
      createStartParams({
        requestFileDownloadToken: async () => token.promise,
        readFile: async () => read.promise,
        saveFile: async (file) => {
          savedFiles.push(file);
          return null;
        },
      }),
    );
    const id = getActiveId();

    useDownloadStore.getState().dismissDownload(id);
    expect(useDownloadStore.getState().downloads).toEqual(new Map());
    expect(useDownloadStore.getState().activeDownloadId).toBeNull();

    useDownloadStore.getState().updateProgress(id, {
      percent: 0.9,
      bytesWritten: 9,
      totalBytes: 10,
      speed: 9,
      eta: 1,
    });
    useDownloadStore.getState().failDownload(id, "stale failure");
    token.resolve({
      token: "offline-token",
      fileName: FILE_NAME,
      mimeType: MIME_TYPE,
      size: FILE_BYTES.byteLength,
      error: null,
    });
    read.resolve({ bytes: FILE_BYTES, size: FILE_BYTES.byteLength });
    await run;

    expect(savedFiles).toEqual([{ bytes: FILE_BYTES, fileName: FILE_NAME, mimeType: MIME_TYPE }]);
    expect(useDownloadStore.getState().downloads).toEqual(new Map());
    expect(useDownloadStore.getState().activeDownloadId).toBeNull();
  });

  it("removes completed and failed entries while preserving the active download", async () => {
    await useDownloadStore.getState().startDownload(createStartParams());
    const completedId = getActiveId();

    await useDownloadStore.getState().startDownload(
      createStartParams({
        requestFileDownloadToken: async () => ({
          token: null,
          fileName: null,
          mimeType: null,
          size: null,
          error: "Retry later",
        }),
      }),
    );
    const failedId = getActiveId();

    const pendingToken = deferred<TokenResponse>();
    const pendingRun = useDownloadStore
      .getState()
      .startDownload(
        createStartParams({ requestFileDownloadToken: async () => pendingToken.promise }),
      );
    const pendingId = getActiveId();

    expect(getDownload(completedId)).toMatchObject({ status: "complete" });
    expect(getDownload(failedId)).toMatchObject({ status: "error", message: "Retry later" });
    expect(getDownload(pendingId)).toMatchObject({ status: "downloading" });

    useDownloadStore.getState().dismissAllCompleted();

    expect(useDownloadStore.getState().downloads).toEqual(
      new Map([[pendingId, getDownload(pendingId)]]),
    );
    expect(useDownloadStore.getState().activeDownloadId).toBe(pendingId);

    pendingToken.resolve({
      token: null,
      fileName: null,
      mimeType: null,
      size: null,
      error: "Still offline",
    });
    await pendingRun;
    expect(getDownload(pendingId)).toMatchObject({ status: "error", message: "Still offline" });
  });
});
