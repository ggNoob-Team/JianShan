import { describe, expect, it } from "vitest";
import { defaultHostAppearance } from "@/hosts/appearance";
import {
  describeConnectionKind,
  formatDiagnosticSection,
  formatHostRuntimeSection,
  formatServerInfoSection,
  redactAppDiagnosticReport,
} from "./app-diagnostic-report";
import { collectDesktopDiagnosticSections } from "./desktop-diagnostic-report";
import type { HostProfile } from "@/types/host-connection";

const host: HostProfile = {
  serverId: "host-media70",
  label: "Workstation",
  password: "super-secret",
  appearance: defaultHostAppearance(),
  lifecycle: {},
  connections: [
    { id: "tcp-1", type: "directTcp", endpoint: "127.0.0.1:6767" },
    {
      id: "relay-1",
      type: "relay",
      relayEndpoint: "relay.example.test",
      daemonPublicKeyB64: "key-secret",
    },
  ],
  preferredConnectionId: "tcp-1",
  createdAt: "2026-12-28T00:00:00Z",
  updatedAt: "2026-12-28T00:00:00Z",
};

describe("diagnostics media behavior", () => {
  it("formats connection and server facts and redacts host secrets", () => {
    expect(describeConnectionKind("directTcp")).toBe("direct TCP");
    expect(describeConnectionKind("unexpected")).toBe("unknown");
    expect(formatDiagnosticSection("Title", [{ label: "Status", value: "ready" }])).toBe(
      "Title\n  Status: ready",
    );
    expect(formatServerInfoSection(null)).toBe("Server info\n  Status: not received");
    const report = redactAppDiagnosticReport(
      "password: super-secret endpoint=127.0.0.1:6767 paseo://host-media70?token=abc",
      [host],
    );
    expect(report).toBe("password: [redacted] endpoint=[redacted] paseo://[redacted]");
  });

  it("renders host runtime status with active connection and probe latency", () => {
    const text = formatHostRuntimeSection({
      host,
      snapshot: {
        serverId: host.serverId,
        connectionStatus: "online",
        hasEverSettledConnection: true,
        activeConnection: { type: "directTcp", endpoint: "127.0.0.1:6767", display: "direct TCP" },
        activeConnectionId: "tcp-1",
        lastOnlineAt: "2026-12-28T01:00:00Z",
        lastError: null,
        agentDirectoryStatus: "ready",
        agentDirectoryError: null,
        hasEverLoadedAgentDirectory: true,
        client: null,
        clientGeneration: 1,
        connectionEpoch: 1,
        probeByConnectionId: new Map([
          ["tcp-1", { status: "available", latencyMs: 12.6 }],
          ["relay-1", { status: "unavailable", latencyMs: null }],
        ]),
      },
    });
    expect(text).toContain("Active connection: direct TCP");
    expect(text).toContain("Connection 1: direct TCP, active, probe=available, latency=13ms");
    expect(text).toContain("Connection 2: relay, inactive, probe=unavailable");
  });

  it("collects complete desktop diagnostics and marks partial failures", async () => {
    const result = await collectDesktopDiagnosticSections({
      getSandboxDiagnostics: async () => ({ enabled: true, reason: "user namespaces" }),
      getStatus: async () => ({
        serverId: "desktop-server",
        status: "running",
        listen: "127.0.0.1:6767",
        hostname: "workstation",
        desktopManaged: true,
        ownedByDesktop: true,
        pid: 42,
        version: "1.2.3",
        home: "/tmp/paseo",
        startedAt: "2026-12-28T00:00:00Z",
        adminUrl: null,
        error: null,
      }),
      getDaemonLogs: async () => ({ logPath: "/tmp/daemon.log", contents: "daemon ready\n" }),
      getAppLogs: async () => ({ logPath: "/tmp/app.log", contents: "renderer ready\n" }),
      getUpdaterDiagnostics: async () => ({
        platform: "linux",
        currentVersion: "1.2.3",
        targetVersion: null,
        shipItDirectory: null,
        targetVersionError: null,
        state: null,
        stdout: null,
        stderr: null,
      }),
    });
    expect(result.status).toBe("done");
    expect(result.sections).toContain(
      "Chromium sandbox\n  State: Enabled\n  Reason: user namespaces",
    );
    expect(result.sections).toContain("Desktop app log tail\n  renderer ready");

    const failed = await collectDesktopDiagnosticSections({
      getSandboxDiagnostics: async () => {
        throw new Error("sandbox unavailable");
      },
      getStatus: async () => {
        throw new Error("daemon unavailable");
      },
      getDaemonLogs: async () => ({ logPath: "", contents: "" }),
      getAppLogs: async () => {
        throw new Error("logs unavailable");
      },
      getUpdaterDiagnostics: async () => {
        throw new Error("updater unavailable");
      },
    });
    expect(failed.status).toBe("failed");
    expect(failed.sections).toContain("Chromium sandbox\n  Error: sandbox unavailable");
    expect(failed.sections).toContain("Desktop app log tail\n  Error: logs unavailable");
  });
});
