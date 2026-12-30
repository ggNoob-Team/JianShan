import { describe, expect, it } from "vitest";
import { resolveWorkspaceRecoveryModel } from "./model";

type RecoveryInput = Parameters<typeof resolveWorkspaceRecoveryModel>[0];

const recoverable = {
  kind: "recoverable" as const,
  workspaceId: "workspace-1",
  workspaceName: "Feature branch",
  action: "restore" as const,
  branch: "feature",
};

function base(overrides: Partial<RecoveryInput> = {}): RecoveryInput {
  return {
    enabled: true,
    connected: true,
    hasClient: true,
    hasServerInfo: true,
    supportsRecovery: true,
    inspection: { pending: false, error: null, data: recoverable },
    unarchive: { pending: false, error: null },
    ...overrides,
  };
}

describe("workspace recovery navigation states", () => {
  it.each([
    { enabled: false, connected: true, hasClient: true },
    { enabled: true, connected: false, hasClient: true },
    { enabled: true, connected: true, hasClient: false },
  ])("stays idle before recovery can be inspected: %j", (state) => {
    expect(resolveWorkspaceRecoveryModel(base(state))).toEqual({ kind: "idle" });
  });

  it("reports the connection and capability gates in order", () => {
    expect(resolveWorkspaceRecoveryModel(base({ hasServerInfo: false }))).toEqual({
      kind: "checking",
    });
    expect(resolveWorkspaceRecoveryModel(base({ supportsRecovery: false }))).toEqual({
      kind: "needsHostUpgrade",
    });
    expect(
      resolveWorkspaceRecoveryModel(
        base({ inspection: { pending: true, error: null, data: undefined } }),
      ),
    ).toEqual({ kind: "checking" });
  });

  it("surfaces inspection failures and unavailable workspaces", () => {
    expect(
      resolveWorkspaceRecoveryModel(
        base({ inspection: { pending: false, error: "daemon timed out", data: undefined } }),
      ),
    ).toEqual({ kind: "inspectionFailed", error: "daemon timed out" });

    const unavailable = {
      kind: "unavailable" as const,
      workspaceId: "workspace-1",
      reason: "workspace_directory_missing" as const,
      message: "Workspace directory is missing",
    };
    expect(
      resolveWorkspaceRecoveryModel(
        base({ inspection: { pending: false, error: null, data: unavailable } }),
      ),
    ).toEqual({ kind: "unavailable", recovery: unavailable });
  });

  it("keeps recoverable workspaces actionable through ready, failed, and restoring phases", () => {
    expect(resolveWorkspaceRecoveryModel(base())).toEqual({
      kind: "recoverable",
      recovery: recoverable,
      phase: "ready",
      error: null,
    });
    expect(
      resolveWorkspaceRecoveryModel(
        base({ unarchive: { pending: false, error: "restore failed" } }),
      ),
    ).toEqual({
      kind: "recoverable",
      recovery: recoverable,
      phase: "failed",
      error: "restore failed",
    });
    expect(
      resolveWorkspaceRecoveryModel(base({ unarchive: { pending: true, error: null } })),
    ).toEqual({
      kind: "recoverable",
      recovery: recoverable,
      phase: "unarchiving",
      error: null,
    });
  });
});
