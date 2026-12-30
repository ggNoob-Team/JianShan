/** @vitest-environment jsdom */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import type { Download } from "@/stores/download-store";
import { DownloadToast } from "./download-toast";

interface MockDownloadState {
  downloads: Map<string, Download>;
  activeDownloadId: string | null;
  dismissDownload: (id: string) => void;
}

const storeState = vi.hoisted<MockDownloadState>(() => ({
  downloads: new Map<string, Download>(),
  activeDownloadId: null,
  dismissDownload: vi.fn(),
}));

vi.mock("@/stores/download-store", () => ({
  useDownloadStore: <T,>(selector: (state: MockDownloadState) => T): T => selector(storeState),
  formatSpeed: (speed: number) => `${speed} B/s`,
  formatEta: (eta: number) => `${eta}s left`,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

void testI18n;

beforeEach(() => {
  storeState.downloads = new Map();
  storeState.activeDownloadId = null;
  vi.mocked(storeState.dismissDownload).mockReset();
  vi.stubGlobal("React", React);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function makeDownload(overrides: Partial<Download> = {}): Download {
  return {
    id: "download-1",
    serverId: "server-1",
    scopeId: "workspace-1",
    fileName: "report.csv",
    status: "downloading",
    startedAt: 1,
    ...overrides,
  };
}

function show(download: Download) {
  storeState.downloads = new Map([[download.id, download]]);
  storeState.activeDownloadId = download.id;
  return render(<DownloadToast />);
}

describe("download toast", () => {
  it("renders nothing without an active download", () => {
    render(<DownloadToast />);
    expect(screen.queryByText("report.csv")).toBeNull();
  });

  it("shows progress details while a download is active", () => {
    show(
      makeDownload({
        progress: {
          percent: 0.42,
          bytesWritten: 42,
          totalBytes: 100,
          speed: 512,
          eta: 8,
        },
      }),
    );

    expect(screen.getByText("report.csv")).not.toBeNull();
    expect(screen.getByText("42% · 512 B/s · 8s left")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows a completed download and lets the user dismiss it", () => {
    vi.useFakeTimers();
    show(makeDownload({ status: "complete" }));

    expect(screen.getByText("Download complete")).not.toBeNull();
    act(() => vi.advanceTimersByTime(3000));
    expect(storeState.dismissDownload).toHaveBeenCalledWith("download-1");
    vi.useRealTimers();
  });

  it("auto-dismisses a failure after keeping its message visible", () => {
    vi.useFakeTimers();
    show(makeDownload({ status: "error", message: "Permission denied" }));

    expect(screen.getByText("Permission denied")).not.toBeNull();
    act(() => vi.advanceTimersByTime(3000));
    expect(storeState.dismissDownload).toHaveBeenCalledTimes(1);
    expect(storeState.dismissDownload).toHaveBeenCalledWith("download-1");
    vi.useRealTimers();
  });
});
