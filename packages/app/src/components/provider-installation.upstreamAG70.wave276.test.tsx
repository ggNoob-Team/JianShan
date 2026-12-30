// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type {
  ProviderInstallationUpdate,
  ProviderInstallationUpdateCheck,
} from "@getpaseo/protocol/messages";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useProviderInstallation } from "./provider-installation";

const client = vi.hoisted(() => ({
  inspectProviderInstallation: vi.fn(),
  checkProviderUpdates: vi.fn(),
  updateProvider: vi.fn(),
  observeProviderUpdates: vi.fn(() => ({
    subscribe: () => () => {},
    ready: Promise.resolve(),
    release: async () => {},
  })),
}));

vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/runtime/host-runtime", () => ({ useHostRuntimeClient: () => client }));
vi.mock("react-i18next", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-i18next")>();
  return { ...actual, useTranslation: () => ({ t: (key: string) => key }) };
});

function createWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

afterEach(() => {
  client.inspectProviderInstallation.mockReset();
  client.checkProviderUpdates.mockReset();
  client.updateProvider.mockReset();
  client.observeProviderUpdates.mockClear();
});

it("mounts the installation reader through loading, success, and update states", async () => {
  client.inspectProviderInstallation.mockResolvedValue({
    error: null,
    installation: {
      inspection: { status: "installed", version: "1.0.0" },
      installUrl: null,
      updateUrl: null,
      canUpdate: true,
    },
  });
  client.checkProviderUpdates.mockResolvedValue({
    error: null,
    updateCheck: {
      status: "available",
      versions: ["1.1.0"],
      message: "new version",
    } satisfies ProviderInstallationUpdateCheck,
  });
  const view = renderHook(
    () => useProviderInstallation({ serverId: "host-a", provider: "codex", visible: true }),
    { wrapper: createWrapper() },
  );

  await waitFor(() => expect(view.result.current.state.status).toBe("ready"));
  expect(
    view.result.current.state.status === "ready" &&
      view.result.current.state.installation?.inspection?.status,
  ).toBe("installed");
  await waitFor(() => expect(view.result.current.updates.status).toBe("ready"));
  expect(view.result.current.action?.current).toBeNull();
  expect(
    view.result.current.updates.status === "ready" &&
      view.result.current.updates.updateCheck?.status,
  ).toBe("available");
});

it("surfaces refresh errors and recovers when the next memory callback succeeds", async () => {
  client.inspectProviderInstallation
    .mockResolvedValueOnce({ error: "inspection failed", installation: null })
    .mockResolvedValueOnce({
      error: null,
      installation: {
        inspection: { status: "not_installed" },
        installUrl: "https://example.test/install",
        updateUrl: null,
        canUpdate: false,
      },
    });
  const view = renderHook(
    () => useProviderInstallation({ serverId: "host-a", provider: "codex", visible: true }),
    { wrapper: createWrapper() },
  );
  await waitFor(() => expect(view.result.current.state.status).toBe("error"));
  expect(view.result.current.state.status === "error" && view.result.current.state.message).toBe(
    "inspection failed",
  );

  act(() => view.result.current.refresh());
  await waitFor(() => expect(view.result.current.state.status).toBe("ready"));
  expect(
    view.result.current.state.status === "ready" &&
      view.result.current.state.installation?.inspection?.status,
  ).toBe("not_installed");
});

it("starts an update, surfaces failure, recovers with the operation, and detaches on unmount", async () => {
  client.inspectProviderInstallation.mockResolvedValue({
    error: null,
    installation: {
      inspection: { status: "installed", version: "1.0.0" },
      installUrl: null,
      updateUrl: null,
      canUpdate: true,
    },
  });
  client.checkProviderUpdates.mockResolvedValue({ error: null, updateCheck: null });
  const running: ProviderInstallationUpdate = {
    operation: { id: "op-1", status: "running", startedAt: "2026-12-30T00:00:00.000Z" },
    output: [],
  };
  client.updateProvider
    .mockResolvedValueOnce({ error: "update failed", update: null })
    .mockResolvedValueOnce({ error: null, update: running });
  let releases = 0;
  client.observeProviderUpdates.mockImplementation(() => ({
    subscribe: () => () => {},
    ready: Promise.resolve(),
    release: async () => {
      releases += 1;
    },
  }));
  const view = renderHook(
    () => useProviderInstallation({ serverId: "host-a", provider: "codex", visible: true }),
    { wrapper: createWrapper() },
  );
  await waitFor(() => expect(view.result.current.action?.start).toBeTypeOf("function"));
  act(() => view.result.current.action?.start());
  await waitFor(() => expect(view.result.current.action?.startError).toBe("update failed"));
  act(() => view.result.current.action?.start());
  await waitFor(() => expect(view.result.current.action?.current?.operation.id).toBe("op-1"));
  expect(view.result.current.action?.current?.operation.status).toBe("running");
  expect(view.result.current.action?.startError).toBeNull();
  view.unmount();
  expect(releases).toBe(1);
});
