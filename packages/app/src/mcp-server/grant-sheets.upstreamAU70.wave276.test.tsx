/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { DaemonPermission, McpServerStatus } from "@getpaseo/protocol/messages";
import { ActionRegistryProvider, createActionRegistry, createActionScopeStore } from "@/actions";
import { ToastProvider } from "@/contexts/toast-context";
import { i18n } from "@/i18n/i18next";
import { ApprovalCodeSheet, TokenCreator, TokenSheet } from "./grant-sheets";
import {
  createMcpServerModel,
  type McpServerClient,
  type McpServerConfigPatch,
  type McpServerModel,
  type McpServerObservation,
} from "./model";
import { fakeCredential, fakeStatus } from "./test-fixtures";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
afterAll(() => vi.unstubAllGlobals());
notifyManager.setScheduler(queueMicrotask);

interface TokenInput {
  label: string;
  permissions: DaemonPermission[];
}
type TokenResult = Awaited<ReturnType<McpServerClient["createMcpServerToken"]>>;
type CodeResult = Awaited<ReturnType<McpServerClient["createMcpServerApprovalCode"]>>;

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolvePromise: ((value: T) => void) | undefined;
  let rejectPromise: ((reason: unknown) => void) | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    resolve(value) {
      if (!resolvePromise) throw new Error("Deferred promise was not initialized");
      resolvePromise(value);
    },
    reject(reason) {
      if (!rejectPromise) throw new Error("Deferred promise was not initialized");
      rejectPromise(reason);
    },
  };
}

function emptyObservation<Snapshot>(): McpServerObservation<Snapshot> {
  return {
    subscribe: () => () => {},
    release: async () => {},
  };
}

function createInMemoryModel(): {
  model: McpServerModel;
  tokenCalls: TokenInput[];
  codeCalls: DaemonPermission[][];
  issuedTokens: TokenResult[];
  issuedCodes: CodeResult[];
  issueToken(input: TokenInput): TokenResult;
  setTokenOperation(operation: (input: TokenInput) => Promise<TokenResult>): void;
  setCodeOperation(operation: (permissions: DaemonPermission[]) => Promise<CodeResult>): void;
} {
  const tokenCalls: TokenInput[] = [];
  const codeCalls: DaemonPermission[][] = [];
  const issuedTokens: TokenResult[] = [];
  const issuedCodes: CodeResult[] = [];
  let tokenOperation: (input: TokenInput) => Promise<TokenResult>;
  let codeOperation: (permissions: DaemonPermission[]) => Promise<CodeResult>;

  const issueToken = (input: TokenInput): TokenResult => {
    const result: TokenResult = {
      credential: fakeCredential({
        id: `cred-${issuedTokens.length + 1}`,
        label: input.label,
      }),
      token: `pmcp_memory_${issuedTokens.length + 1}_secret`,
    };
    issuedTokens.push(result);
    return result;
  };

  tokenOperation = async (input) => issueToken(input);
  codeOperation = async () => {
    const result: CodeResult = {
      code: `CODE-${String(issuedCodes.length + 1).padStart(5, "0")}`,
      expiresAt: "2026-01-01T00:10:00.000Z",
    };
    issuedCodes.push(result);
    return result;
  };

  const client: McpServerClient = {
    getLastServerInfoMessage: () => ({ features: { mcpServer: true, mcpServerOAuth: true } }),
    observeMcpServerStatus: () => emptyObservation<{ status: McpServerStatus }>(),
    observeMcpServerAccess: () => emptyObservation(),
    configureMcpServer: async (_patch: McpServerConfigPatch) => fakeStatus(),
    listTunnelProviders: async () => ({ providers: [] }),
    createMcpServerToken: (input) => {
      tokenCalls.push(input);
      return tokenOperation(input);
    },
    revokeMcpServerCredential: async (_credentialId: string) => true,
    decideMcpServerApproval: async (_input) => {},
    createMcpServerApprovalCode: (permissions) => {
      codeCalls.push(permissions);
      return codeOperation(permissions);
    },
  };
  const model = createMcpServerModel({ getClient: () => client, subscribe: () => () => {} });
  model.subscribe(() => {});

  return {
    model,
    tokenCalls,
    codeCalls,
    issuedTokens,
    issuedCodes,
    issueToken,
    setTokenOperation(operation) {
      tokenOperation = operation;
    },
    setCodeOperation(operation) {
      codeOperation = operation;
    },
  };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function unmount() {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
}

afterEach(unmount);

function mount(node: React.ReactNode) {
  unmount();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const scopes = createActionScopeStore();
  const actions = createActionRegistry({ scopes });
  act(() => {
    root?.render(
      <ActionRegistryProvider actions={actions} scopes={scopes}>
        <QueryClientProvider client={queryClient}>
          <I18nextProvider i18n={i18n}>
            <ToastProvider>{node}</ToastProvider>
          </I18nextProvider>
        </QueryClientProvider>
      </ActionRegistryProvider>,
    );
  });
}

function byTestId(testID: string): HTMLElement {
  const found = document.querySelector(`[data-testid="${testID}"]`);
  if (!(found instanceof HTMLElement)) throw new Error(`Nothing rendered as ${testID}`);
  return found;
}

async function press(testID: string) {
  await act(async () => {
    byTestId(testID).click();
  });
}

async function flushReact() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("MCP grant sheets", () => {
  it("keeps token creation pending, blocks duplicates, and then shows the issued token", async () => {
    const pending = deferred<TokenResult>();
    const harness = createInMemoryModel();
    harness.setTokenOperation(() => pending.promise);
    mount(<TokenCreator model={harness.model} defaultName="Build script" />);

    await press("mcp-server-token-create");
    await flushReact();
    const createButton = byTestId("mcp-server-token-create");
    expect(harness.tokenCalls).toEqual([
      { label: "Build script", permissions: ["daemon.read", "workspace.read"] },
    ]);
    expect(createButton).toBeInstanceOf(HTMLButtonElement);
    if (!(createButton instanceof HTMLButtonElement)) {
      throw new Error("Create control did not render as a button");
    }
    expect(createButton.disabled).toBe(true);
    expect(createButton.querySelector('[role="progressbar"]')).not.toBeNull();

    await act(async () => {
      createButton.click();
    });
    expect(harness.tokenCalls).toHaveLength(1);

    await act(async () => {
      pending.resolve(harness.issueToken(harness.tokenCalls[0]));
      await pending.promise;
    });
    await flushReact();
    expect(byTestId("mcp-server-token-value").textContent).toBe("pmcp_memory_1_secret");
    expect(document.body.textContent).toContain("Copy this token now.");
    expect(document.querySelector('[data-testid="mcp-server-token-create"]')).toBeNull();
  });

  it("keeps a token failure visible and retries into a fresh in-memory token", async () => {
    const harness = createInMemoryModel();
    let attempts = 0;
    harness.setTokenOperation(async (input) => {
      attempts += 1;
      if (attempts === 1) throw new Error("token service unavailable");
      return harness.issueToken(input);
    });
    mount(<TokenCreator model={harness.model} defaultName="Retry token" />);

    await press("mcp-server-token-create");
    await flushReact();
    expect(document.body.textContent).toContain(
      "Could not create the token: token service unavailable",
    );
    expect(document.querySelector('[data-testid="mcp-server-token-value"]')).toBeNull();
    expect(harness.tokenCalls).toHaveLength(1);

    await press("mcp-server-token-create");
    await flushReact();
    expect(harness.tokenCalls).toHaveLength(2);
    expect(byTestId("mcp-server-token-value").textContent).toBe("pmcp_memory_1_secret");
    expect(harness.issuedTokens).toHaveLength(1);
  });

  it("mounts TokenSheet only when visible and routes its close action to the owner", async () => {
    const harness = createInMemoryModel();
    const onClose = vi.fn();
    mount(<TokenSheet model={harness.model} visible={false} onClose={onClose} />);
    expect(document.querySelector('[data-testid="mcp-server-token-sheet"]')).toBeNull();
    expect(document.querySelector('[data-testid="mcp-server-token-name"]')).toBeNull();

    mount(<TokenSheet model={harness.model} visible onClose={onClose} />);
    expect(byTestId("mcp-server-token-sheet")).not.toBeNull();
    expect(byTestId("mcp-server-token-name")).not.toBeNull();
    const close = document.querySelector('[aria-label="Close"]');
    expect(close).toBeInstanceOf(HTMLElement);
    await act(async () => {
      if (!(close instanceof HTMLElement)) throw new Error("Close control did not mount");
      close.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("creates an approval code through the mounted sheet and shows the one-time result", async () => {
    const harness = createInMemoryModel();
    const onClose = vi.fn();
    mount(<ApprovalCodeSheet model={harness.model} visible onClose={onClose} />);

    await press("mcp-server-code-create");
    await flushReact();
    expect(harness.codeCalls).toEqual([["daemon.read", "workspace.read"]]);
    expect(harness.issuedCodes).toEqual([
      { code: "CODE-00001", expiresAt: "2026-01-01T00:10:00.000Z" },
    ]);
    expect(byTestId("mcp-server-code-value").textContent).toContain("CODE-00001");
    expect(document.querySelector('[data-testid="mcp-server-code-create"]')).toBeNull();
  });

  it("keeps approval-code errors actionable and retries to success", async () => {
    const harness = createInMemoryModel();
    let attempts = 0;
    harness.setCodeOperation(async (permissions) => {
      attempts += 1;
      if (attempts === 1) throw new Error("approval endpoint unavailable");
      const result: CodeResult = {
        code: "RETRY-00001",
        expiresAt: "2026-01-01T00:10:00.000Z",
      };
      harness.issuedCodes.push(result);
      expect(permissions).toEqual(["daemon.read", "workspace.read"]);
      return result;
    });
    const onClose = vi.fn();
    mount(<ApprovalCodeSheet model={harness.model} visible onClose={onClose} />);

    await press("mcp-server-code-create");
    await flushReact();
    expect(document.body.textContent).toContain(
      "Could not create the code: approval endpoint unavailable",
    );
    expect(document.querySelector('[data-testid="mcp-server-code-value"]')).toBeNull();

    await press("mcp-server-code-create");
    await flushReact();
    expect(harness.codeCalls).toHaveLength(2);
    expect(byTestId("mcp-server-code-value").textContent).toContain("RETRY-00001");
  });
});
