export { DaemonLinkEndpoint, VirtualHostSocket } from "./link.js";
export { ConnectedHostSession } from "./session.js";
import { randomUUID, createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Logger } from "pino";
import {
  createHostClient,
  createHostChannelTransport,
  createHostTransportFactory,
  parseHostTarget,
  HostTransportBudget,
} from "@getpaseo/client/node";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { DaemonTransportFactory } from "@getpaseo/client/internal/daemon-client-transport-types";
import {
  MAX_HOST_DEVICE_REMARK_LENGTH,
  HostSummarySchema,
  HostAddSchema,
  HostUpdateSchema,
  type HostDirectory,
  type HostDeviceSummary,
  type HostSummary,
  type HostAdd,
  type HostUpdate,
} from "@getpaseo/protocol/hosts";
import { normalizeClientName } from "@getpaseo/protocol/agent-actor";
import { loadRoles } from "../admin/admin-data.js";
import {
  WSTunnelHelloMessageSchema,
  type DaemonPermission,
  type HelloClientPlatform,
  type WSHelloMessage,
} from "@getpaseo/protocol/messages";
import { webSocketProxyAgent } from "../network/index.js";

function resolveNodeHostOs(platform: NodeJS.Platform): {
  platform: HelloClientPlatform;
  osName?: string;
} {
  if (platform === "darwin") return { platform: "macos", osName: "macOS" };
  if (platform === "linux") return { platform: "linux", osName: "Linux" };
  if (platform === "win32") return { platform: "windows", osName: "Windows" };
  return { platform: "unknown" };
}

export class HostError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly serverId?: string,
  ) {
    super(message);
  }
}
const SavedSchema = HostSummarySchema.extend({
  connection: z.string(),
  /** Remote clientName that created the local-sharing registration. */
  sharedClientName: z.string().nullable().optional(),
});
type Saved = z.infer<typeof SavedSchema>;
const DEVICE_REMARKS_FILE = "device-remarks.json";
const DeviceRemarksSchema = z.record(
  z.string().min(1).max(256),
  z.string().min(1).max(MAX_HOST_DEVICE_REMARK_LENGTH),
);
export interface HostActor {
  sourceId: string;
  manageSources: boolean;
  clientName?: string;
  originServerId?: string | null;
}
interface Live {
  client: DaemonClient;
  accepted: boolean;
  version: string | null;
  permissions?: DaemonPermission[];
  connectedAt: string | null;
  stop(): void;
}
interface Route {
  registrationId: string;
  close(code?: string, message?: string): void;
}

/** Daemon-owned configuration, identity pinning, retry and routed session lifetime. */
export interface ConnectedHostsOptions {
  home: string;
  self: HostDirectory["self"] & { version?: string };
  logger?: Logger;
}

export class ConnectedHosts {
  private readonly budget = new HostTransportBudget();
  private rows: Saved[] = [];
  private readonly remarks = new Map<string, string>();
  private readonly live = new Map<string, Live>();
  private readonly routes = new Set<Route>();
  private readonly listeners = new Map<() => void, HostActor>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly ready: Promise<void>;
  private closed = false;
  private readonly home: string;
  private readonly self: HostDirectory["self"] & { version?: string };
  private readonly logger?: Logger;
  constructor(options: ConnectedHostsOptions) {
    this.home = options.home;
    this.self = options.self;
    this.logger = options.logger;
    this.ready = this.load();
    void this.ready.catch(() => {});
  }
  private async load(): Promise<void> {
    try {
      this.rows = z
        .array(SavedSchema)
        .parse(JSON.parse(await readFile(join(this.home, "hosts.json"), "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new Error("Cannot read saved connected hosts", { cause: error });
    }
    try {
      const parsed = DeviceRemarksSchema.parse(
        JSON.parse(await readFile(join(this.home, DEVICE_REMARKS_FILE), "utf8")),
      );
      this.remarks.clear();
      for (const [sourceKey, remark] of Object.entries(parsed)) {
        this.remarks.set(sourceKey, remark);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new Error("Cannot read saved device remarks", { cause: error });
    }
    if (this.closed) return;
    for (const row of this.rows) {
      row.status = row.enabled ? "connecting" : "disabled";
      row.nextRetryAt = null;
      this.start(row);
    }
  }
  async listAll(): Promise<HostDirectory> {
    await this.ready;
    return {
      self: { serverId: this.self.serverId, label: this.self.label },
      hosts: this.rows.map((row) => this.summary(row)),
    };
  }
  async sharedDevices(clientName?: string) {
    await this.ready;
    return this.rows
      .filter(
        (row) => row.metadata.autoRegistered === "local" && row.serverId !== this.self.serverId,
      )
      .map((row) => {
        const live = this.live.get(row.registrationId);
        const online = row.status === "online" && !!live?.accepted && live.client.isConnected;
        const allowed = this.allowsSameUser(row, clientName);
        const info = online && allowed ? live.client.getLastServerInfoMessage() : undefined;
        return {
          registrationId: row.registrationId,
          serverId: row.serverId,
          name: row.label,
          remark: this.remarkFor(row),
          status: row.status,
          enabled: row.enabled,
          online,
          allowed,
          sameUserOnly: row.metadata.onlySameUser === "true",
          permissions: info?.permissions,
          localJobs: info?.features?.localJobs === true,
        };
      });
  }
  async listFor(actor: HostActor): Promise<HostDirectory> {
    await this.ready;
    const visibleRows = this.rows.filter(
      (row) => actor.manageSources || row.source.id === actor.sourceId,
    );
    const currentRow = actor.originServerId
      ? visibleRows.find((row) => row.serverId === actor.originServerId)
      : undefined;
    return {
      self: { serverId: this.self.serverId, label: this.self.label },
      hosts: visibleRows.map((row) => this.summary(row)),
      ...(actor.originServerId
        ? {
            current: {
              serverId: actor.originServerId,
              registrationId: currentRow?.registrationId ?? null,
              label: currentRow?.label ?? null,
            },
          }
        : {}),
    };
  }
  async listDevices(
    activeControlSessionsByOrigin: ReadonlyMap<string, number>,
  ): Promise<HostDeviceSummary[]> {
    await this.ready;
    const statusOrder: Record<HostSummary["status"], number> = {
      online: 0,
      connecting: 1,
      error: 2,
      offline: 3,
      disabled: 4,
    };
    const deviceRows = this.rows.filter((row) => row.metadata.autoRegistered === "local");
    const activity = await Promise.all(
      deviceRows.map(async (row) => {
        const live = this.live.get(row.registrationId);
        const hostControlSessionCount = activeControlSessionsByOrigin.get(row.source.key) ?? 0;
        if (row.status !== "online" || !live?.accepted || !live.client.isConnected) {
          return {
            activityKnown: false,
            activeAgentCount: 0,
            activeControlSessionCount: 0,
          };
        }
        try {
          const targetActivity = await live.client.getDeviceActivity({ timeout: 1_500 });
          return {
            activityKnown: true,
            activeAgentCount: targetActivity.activeAgentCount,
            activeControlSessionCount:
              targetActivity.activeControlSessionCount + hostControlSessionCount,
          };
        } catch {
          return {
            activityKnown: hostControlSessionCount > 0,
            activeAgentCount: 0,
            activeControlSessionCount: hostControlSessionCount,
          };
        }
      }),
    );
    return deviceRows
      .map((row, index) => {
        const currentActivity = activity[index]!;
        return {
          registrationId: row.registrationId,
          serverId: row.serverId,
          sourceKey: row.source.key,
          name: row.label?.trim() || row.serverId || row.targetDescription,
          status: row.status,
          activityKnown: currentActivity.activityKnown,
          activeAgentCount: currentActivity.activeAgentCount,
          activeControlSessionCount: currentActivity.activeControlSessionCount,
          lastOnlineAt: row.lastOnlineAt,
          error: row.error ? { ...row.error } : null,
          remark: this.remarkFor(row),
        };
      })
      .sort(
        (left, right) =>
          Number(right.status === "online") - Number(left.status === "online") ||
          statusOrder[left.status] - statusOrder[right.status] ||
          left.name.localeCompare(right.name),
      );
  }
  observe(actor: HostActor, changed: () => void): () => void {
    this.listeners.set(changed, actor);
    return () => this.listeners.delete(changed);
  }
  private changed(row: Saved): void {
    for (const [listener, actor] of this.listeners) {
      if (actor.manageSources || row.source.id === actor.sourceId) listener();
    }
  }
  private async persist(rows: Saved[]): Promise<void> {
    await mkdir(this.home, { recursive: true });
    const temp = join(this.home, `.hosts-${randomUUID()}.tmp`);
    try {
      await writeFile(temp, JSON.stringify(rows), { mode: 0o600 });
      await rename(temp, join(this.home, "hosts.json"));
    } finally {
      await rm(temp, { force: true });
    }
  }
  private async persistDeviceRemarks(): Promise<void> {
    await mkdir(this.home, { recursive: true });
    const temp = join(this.home, `.device-remarks-${randomUUID()}.tmp`);
    const record = Object.fromEntries(
      [...this.remarks.entries()].sort(([left], [right]) => left.localeCompare(right)),
    );
    try {
      await writeFile(temp, JSON.stringify(record), { mode: 0o600 });
      await rename(temp, join(this.home, DEVICE_REMARKS_FILE));
    } finally {
      await rm(temp, { force: true });
    }
  }
  private mutate<T>(run: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      await this.ready;
      if (this.closed) throw new HostError("host_offline", "Daemon is stopping");
      return run();
    });
    this.queue = result.catch(() => {});
    return result;
  }
  private summary(row: Saved): HostSummary {
    const { connection: _secret, sharedClientName: _sharedClientName, ...summary } = row;
    const live = this.live.get(row.registrationId);
    const enriched =
      live?.accepted && row.status === "online"
        ? {
            ...summary,
            ...(live.version !== null ? { version: live.version } : {}),
            ...(live.permissions ? { permissions: [...live.permissions] } : {}),
            ...(live.connectedAt ? { connectedAt: live.connectedAt } : {}),
          }
        : summary;
    return structuredClone({ ...enriched, remark: this.remarkFor(row) });
  }
  private remarkFor(row: Saved): string | null {
    return this.remarks.get(row.source.key) ?? null;
  }
  private async canEditDeviceRemarks(actor: HostActor): Promise<boolean> {
    if (actor.manageSources) return true;
    const clientName = normalizeClientName(actor.clientName);
    if (!clientName) return false;
    const roles = await loadRoles(this.home).catch(() => []);
    return roles.find((role) => role.name === clientName)?.role === "admin";
  }
  setDeviceRemark(
    registrationId: string,
    remark: string | null,
    actor: HostActor,
  ): Promise<{ registrationId: string; remark: string | null }> {
    return this.mutate(async () => {
      if (!(await this.canEditDeviceRemarks(actor))) {
        throw new HostError("permission_denied", "Only a host admin can edit device remarks");
      }
      const row = this.require(registrationId);
      if (row.metadata.autoRegistered !== "local") {
        throw new HostError("host_unknown", "Unknown hosted device");
      }
      const normalized = normalizeDeviceRemark(remark);
      if (normalized && normalized.length > MAX_HOST_DEVICE_REMARK_LENGTH) {
        throw new HostError(
          "invalid_request",
          `Device remarks cannot exceed ${MAX_HOST_DEVICE_REMARK_LENGTH} characters`,
        );
      }
      const sourceKey = row.source.key;
      if (normalized) this.remarks.set(sourceKey, normalized);
      else this.remarks.delete(sourceKey);
      await this.persistDeviceRemarks();
      for (const candidate of this.rows) {
        if (candidate.source.key === sourceKey) this.changed(candidate);
      }
      return { registrationId, remark: normalized };
    });
  }
  add(input: HostAdd, actor: HostActor): Promise<HostSummary> {
    return this.mutate(async () => {
      input = HostAddSchema.parse(input);
      const target = parseHostTarget(input.connection);
      const source = { id: actor.sourceId, key: input.sourceKey ?? randomUUID() };
      const existing = this.rows.find(
        (row) => row.source.id === source.id && row.source.key === source.key,
      );
      if (existing) {
        if (
          existing.connection === input.connection &&
          existing.label === (input.label ?? null) &&
          JSON.stringify(Object.entries(existing.metadata).sort()) ===
            JSON.stringify(Object.entries(input.metadata ?? {}).sort())
        )
          return this.summary(existing);
        throw new HostError(
          "source_conflict",
          "This source key already exists. Update its registration explicitly.",
        );
      }
      if (this.rows.length >= 128)
        throw new HostError("resource_limit", "Remove a host before adding another (limit 128)");
      const row: Saved = {
        registrationId: `hst_${randomUUID()}`,
        serverId: null,
        connection: input.connection,
        label: input.label ?? null,
        metadata: input.metadata ?? {},
        source,
        enabled: true,
        status: "connecting",
        targetDescription: target.description,
        lastOnlineAt: null,
        nextRetryAt: null,
        error: null,
        sharedClientName:
          input.metadata?.autoRegistered === "local" && input.metadata.onlySameUser === "true"
            ? (normalizeClientName(actor.clientName) ?? null)
            : null,
      };
      await this.persist([...this.rows, row]);
      this.rows.push(row);
      this.start(row);
      this.changed(row);
      return this.summary(row);
    });
  }
  update(id: string, patch: HostUpdate, actor: HostActor): Promise<HostSummary> {
    return this.mutate(async () => {
      patch = HostUpdateSchema.parse(patch);
      const previous = this.require(id);
      if (actor.sourceId !== previous.source.id && !actor.manageSources)
        throw new HostError(
          "permission_denied",
          "Only the source or access manager can update this host",
        );
      if (patch.replaceIdentity && patch.connection === undefined)
        throw new HostError(
          "invalid_connection",
          "Identity replacement requires a replacement connection",
        );
      const row: Saved = {
        ...previous,
        ...(patch.label !== undefined ? { label: patch.label } : {}),
        ...(patch.metadata !== undefined ? { metadata: patch.metadata } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      };
      row.sharedClientName = nextSharedClientName({
        metadata: row.metadata,
        metadataChanged: patch.metadata !== undefined,
        previous,
        actor,
      });
      if (patch.connection !== undefined) {
        row.connection = patch.connection;
        row.targetDescription = parseHostTarget(patch.connection).description;
      }
      if (patch.replaceIdentity) row.serverId = null;
      const restart =
        patch.connection !== undefined || patch.enabled !== undefined || patch.replaceIdentity;
      if (restart) {
        row.status = row.enabled ? "connecting" : "disabled";
        row.error = null;
        row.nextRetryAt = null;
      }
      const rows = this.rows.map((entry) => (entry === previous ? row : entry));
      await this.persist(rows);
      if (restart) this.stop(id, row.enabled ? "host_offline" : "host_disabled");
      this.closeChangedSharingRoutes(previous, row);
      Object.assign(previous, row);
      this.rows = rows.map((entry) => (entry === row ? previous : entry));
      if (restart) this.start(previous);
      this.changed(previous);
      return this.summary(previous);
    });
  }
  private closeChangedSharingRoutes(previous: Saved, row: Saved): void {
    const changed =
      row.metadata.autoRegistered !== previous.metadata.autoRegistered ||
      row.metadata.onlySameUser !== previous.metadata.onlySameUser ||
      row.sharedClientName !== previous.sharedClientName;
    if (!changed) return;
    for (const route of this.routes) {
      if (route.registrationId === row.registrationId)
        route.close("permission_denied", "Device sharing policy changed");
    }
  }
  remove(id: string, actor: HostActor): Promise<void> {
    return this.mutate(async () => {
      const row = this.require(id);
      if (actor.sourceId !== row.source.id && !actor.manageSources)
        throw new HostError(
          "permission_denied",
          "Only the source or access manager can remove this host.",
        );
      const rows = this.rows.filter((entry) => entry !== row);
      await this.persist(rows);
      this.stop(id, "host_unknown");
      this.rows = rows;
      this.changed(row);
    });
  }
  private require(id: string): Saved {
    const row = this.rows.find((entry) => entry.registrationId === id);
    if (!row) throw new HostError("host_unknown", "Unknown host registration");
    return row;
  }
  private stop(id: string, code = "host_offline"): void {
    this.live.get(id)?.stop();
    this.live.delete(id);
    for (const route of this.routes)
      if (route.registrationId === id)
        route.close(code, "Host access was disabled, replaced or removed");
  }
  private start(
    row: Saved,
    resume?: { failures: number; transports: DaemonTransportFactory },
  ): void {
    if (!row.enabled || this.closed) return;
    const transports =
      resume?.transports ??
      createHostTransportFactory(row.connection, this.budget, {
        webSocketAgent: webSocketProxyAgent,
      });
    let stopped = false;
    let attempts = resume?.failures ?? 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const { platform: hostPlatform, osName: hostOsName } = resolveNodeHostOs(process.platform);
    const client = createHostClient(row.connection, {
      clientId: `host-link-${this.self.serverId}-${row.registrationId}`,
      connectTimeoutMs: 10000,
      transportFactory: transports,
      ...(this.self.version ? { appVersion: this.self.version } : {}),
      clientInfo: {
        name: this.self.label,
        appKind: "daemon",
        platform: hostPlatform,
        ...(hostOsName ? { osName: hostOsName } : {}),
      },
      hostLink: true,
    });
    const live: Live = {
      client,
      accepted: false,
      version: null,
      connectedAt: null,
      stop: () => {
        stopped = true;
        clearTimeout(retry);
        void client.close();
      },
    };
    this.live.set(row.registrationId, live);
    const accept = async () => {
      try {
        const info = client.getLastServerInfoMessage();
        if (!info) throw new HostError("host_offline", "No daemon identity received");
        if (row.serverId && info.serverId !== row.serverId)
          throw new HostError(
            "server_id_mismatch",
            "Daemon identity changed. Verify the destination and explicitly replace its identity.",
          );
        if (!row.serverId)
          await this.mutate(async () => {
            if (stopped) return;
            const discovered = { ...row, serverId: info.serverId };
            await this.persist(this.rows.map((entry) => (entry === row ? discovered : entry)));
            row.serverId = info.serverId;
          });
        if (info.serverId === this.self.serverId)
          throw new HostError(
            "self_host",
            "This connection reaches this daemon. Remove it or replace the connection.",
          );
        if (
          this.rows.find(
            (entry) => entry.source.id === row.source.id && entry.serverId === info.serverId,
          ) !== row
        )
          throw new HostError(
            "duplicate_host",
            "Another registration already owns this daemon. Remove the duplicate registration.",
          );
        if (info.features?.connectedHosts !== true || info.features?.hostMultiplexing !== true)
          throw new HostError(
            "unsupported_capability",
            "Update the destination daemon to use connected hosts; retrying automatically.",
          );
        // Pin and persist under the same writer as management to prevent discovery races.
        await this.mutate(async () => {
          if (stopped) return;
          if (
            this.rows.find(
              (entry) => entry.source.id === row.source.id && entry.serverId === info.serverId,
            ) !== row
          )
            throw new HostError("duplicate_host", "Another registration already owns this daemon");
          const next = {
            ...row,
            serverId: info.serverId,
            status: "online" as const,
            lastOnlineAt: new Date().toISOString(),
            error: null,
            nextRetryAt: null,
          };
          await this.persist(this.rows.map((entry) => (entry === row ? next : entry)));
          if (stopped || client.getLastServerInfoMessage() !== info || !client.isConnected) return;
          Object.assign(row, next);
          live.accepted = true;
          live.version = info.version ?? null;
          live.permissions = info.permissions ? [...info.permissions] : undefined;
          live.connectedAt = next.lastOnlineAt;
          attempts = 0;
          this.logger?.info({ registrationId: row.registrationId }, "Connected host is online");
          this.changed(row);
        });
      } catch (error) {
        if (stopped) return;
        row.error = connectionFailure(error, client.helloRejection !== null) ?? {
          code: "host_offline",
          message: "Host connection failed",
        };
        if (terminalFailures.has(row.error.code)) {
          row.status = "error";
          row.nextRetryAt = null;
        } else {
          stopped = true;
          retry = this.scheduleAcceptanceRetry(row, attempts, transports);
        }
        this.changed(row);
        await client.close();
      }
    };
    client.subscribeConnectionStatus((state) => {
      if (stopped || row.status === "error") return;
      live.accepted = false;
      live.version = null;
      live.permissions = undefined;
      live.connectedAt = null;
      if (state.status === "connected") {
        void accept();
        return;
      }
      for (const route of this.routes)
        if (route.registrationId === row.registrationId) route.close();
      row.status = state.status === "connecting" ? "connecting" : "offline";
      row.nextRetryAt = state.status === "disconnected" ? (state.nextRetryAt ?? null) : null;
      if (state.status === "disconnected") {
        row.error = connectionFailure(undefined, client.helloRejection !== null) ?? {
          code: "host_offline",
          message: "Cannot reach host. Check the connection; retrying automatically.",
        };
        if (row.error.code === "authentication_failed") {
          row.status = "error";
          row.nextRetryAt = null;
          client.setReconnectEnabled(false);
          void client.close();
        } else if (state.failureCode === "ssh_authentication_failed") {
          row.error = {
            code: state.failureCode,
            message: `${state.reason ?? "SSH authentication failed."} Retrying automatically.`,
          };
          this.logger?.warn(
            {
              registrationId: row.registrationId,
              code: row.error.code,
              nextRetryAt: row.nextRetryAt,
            },
            "Connected host SSH authentication failed; retrying",
          );
        }
      } else if (row.error?.code !== "unsupported_capability") row.error = null;
      this.changed(row);
    });
    void client.connect().catch(() => {});
  }
  private scheduleAcceptanceRetry(
    row: Saved,
    failures: number,
    transports: DaemonTransportFactory,
  ): ReturnType<typeof setTimeout> {
    const delay = acceptanceRetryDelayMs(failures);
    row.status = "offline";
    row.nextRetryAt = new Date(Date.now() + delay).toISOString();
    const retry = setTimeout(() => this.start(row, { failures: failures + 1, transports }), delay);
    retry.unref();
    return retry;
  }
  async openRoute(input: {
    serverId: string;
    deviceRegistrationId?: string;
    scopeId: string;
    sourceId: string;
    manageSources: boolean;
    clientName?: string;
    originSessionId: string;
    permissions: readonly DaemonPermission[];
    signal: AbortSignal;
    frame(data: string | Uint8Array): void | Promise<void>;
    ended(code: string, message: string): void;
  }): Promise<{ send(data: string | Uint8Array): void; close(): void }> {
    await this.ready;
    const candidates = this.rows.filter(
      (entry) =>
        entry.serverId === input.serverId &&
        (input.deviceRegistrationId === undefined ||
          (entry.registrationId === input.deviceRegistrationId &&
            entry.metadata.autoRegistered === "local")) &&
        (input.manageSources || entry.source.id === input.sourceId),
    );
    if (candidates.length === 0)
      throw new HostError("host_unknown", `Unknown host ${input.serverId}`, input.serverId);
    const enabledCandidates = candidates.filter((entry) => entry.enabled);
    if (enabledCandidates.length === 0)
      throw new HostError(
        "host_disabled",
        `Enable host ${input.serverId} before using it`,
        input.serverId,
      );
    const row = enabledCandidates.find((entry) => this.allowsSameUser(entry, input.clientName));
    if (!row)
      throw new HostError(
        "permission_denied",
        "Only the same user can control this local host",
        input.serverId,
      );
    if (row.status !== "online")
      throw new HostError(
        row.error?.code ?? "host_offline",
        row.error?.message ?? `Host ${input.serverId} is offline`,
        input.serverId,
      );
    if (this.routes.size >= 128) throw new HostError("resource_limit", "Too many routed sessions");
    const live = this.live.get(row.registrationId);
    const client = live?.client;
    if (!live?.accepted || !client?.isConnected)
      throw new HostError("host_offline", "Host is offline", input.serverId);
    const transport = createHostChannelTransport(
      client,
      input.serverId,
      randomUUID(),
      null,
      true,
    )({ url: "ws://host-link/ws" });
    let closed = false;
    let verified = false;
    let helloSent = false;
    const timer = setTimeout(() => route.close("host_offline", "Host handshake timed out"), 15000);
    timer.unref();
    const route: Route = {
      registrationId: row.registrationId,
      close: (code = "host_offline", message = `Host ${input.serverId} disconnected`) => {
        if (closed) return;
        closed = true;
        input.signal.removeEventListener("abort", abort);
        clearTimeout(timer);
        this.routes.delete(route);
        try {
          transport.close();
        } finally {
          failed(new HostError(code, message, input.serverId));
          input.ended(code, message);
        }
      },
    };
    this.routes.add(route);
    const abort = () =>
      route.close("host_offline", "Origin session closed or its authority changed");
    input.signal.addEventListener("abort", abort, { once: true });
    let opened!: () => void;
    let failed!: (error: unknown) => void;
    const ready = new Promise<void>((resolve, reject) => {
      opened = resolve;
      failed = reject;
    });
    if (input.signal.aborted) {
      route.close();
    }
    transport.onOpen(opened);
    transport.onError((error) => {
      const authenticationFailed =
        error instanceof Error && "code" in error && error.code === "authentication_failed";
      const code = authenticationFailed ? "authentication_failed" : "host_offline";
      const message = authenticationFailed
        ? "Host authentication failed. Check the SSH configuration and daemon credentials."
        : "Host transport failed";
      failed(new HostError(code, message, input.serverId));
      route.close(code, message);
    });
    transport.onClose(() => {
      failed(new HostError("host_offline", "Host transport closed"));
      route.close();
    });
    transport.onMessage((data, binary) => {
      if (closed) return;
      if (!verified) {
        if (binary) {
          route.close();
          return;
        }
        try {
          const envelope = JSON.parse(String(data));
          if (envelope.type === "hello.rejected") {
            route.close("authentication_failed", "Replace the host credentials");
            return;
          }
          const info =
            envelope.type === "session" && envelope.message.type === "status"
              ? envelope.message.payload
              : null;
          if (info?.status !== "server_info") return;
          if (info.serverId !== row.serverId) {
            route.close(
              "server_id_mismatch",
              "Host identity changed; explicit replacement required",
            );
            return;
          }
          if (info.features?.connectedHosts !== true) {
            route.close("unsupported_capability", "Update the destination daemon");
            return;
          }
          verified = true;
          clearTimeout(timer);
        } catch {
          route.close();
          return;
        }
      }
      return input.frame(binary ? (data as Uint8Array) : String(data));
    });
    await ready;
    if (closed) throw new HostError("host_offline", "Host closed during connection");
    return {
      close: () => route.close(),
      send: (data) => {
        const binary = typeof data !== "string";
        if (closed) throw new HostError("host_offline", "Host is offline");
        if (
          !helloSent &&
          !binary &&
          WSTunnelHelloMessageSchema.safeParse(JSON.parse(data)).success
        ) {
          // B redeems the ticket under this link's ceiling. A pinned B's identity when it
          // accepted the link, so the tunnel's frames pass through without a server_info.
          helloSent = true;
          verified = true;
          clearTimeout(timer);
        }
        if (!helloSent) {
          if (binary) throw new HostError("invalid_message", "Expected hello");
          const hello = JSON.parse(data as string) as WSHelloMessage;
          if (hello.type !== "hello") throw new HostError("invalid_message", "Expected hello");
          const clientId = `route-${createHash("sha256")
            .update(
              JSON.stringify([
                this.self.serverId,
                input.sourceId,
                input.originSessionId,
                input.scopeId,
              ]),
            )
            .digest("hex")}`;
          transport.send(
            JSON.stringify({
              ...hello,
              clientId,
              // Use the same actor for target attribution as for reverse-share admission.
              clientName: input.clientName,
              routed: true,
              producer: { serverId: this.self.serverId, sourceId: input.sourceId },
              sessionPermissions: input.permissions,
              auth: undefined,
            }),
          );
          helloSent = true;
          return;
        }
        if (!verified) throw new HostError("host_offline", "Host identity has not been verified");
        const rejectWrite = () =>
          route.close("resource_limit", "Host buffer limit reached or transport unavailable");
        try {
          const write = transport.send(data);
          if (write) void write.catch(rejectWrite);
        } catch {
          rejectWrite();
        }
      },
    };
  }
  async close(): Promise<void> {
    this.closed = true;
    await this.ready;
    await this.queue;
    for (const id of this.live.keys()) this.stop(id);
    for (const route of this.routes) route.close();
    this.listeners.clear();
  }
  private allowsSameUser(row: Saved, clientName: string | undefined): boolean {
    if (row.metadata.autoRegistered !== "local" || row.metadata.onlySameUser !== "true")
      return true;
    const expected = normalizeClientName(row.sharedClientName);
    const actual = normalizeClientName(clientName);
    return Boolean(expected && actual && expected === actual);
  }
}

function nextSharedClientName(input: {
  metadata: Saved["metadata"];
  metadataChanged: boolean;
  previous: Saved;
  actor: HostActor;
}): string | null {
  if (!input.metadataChanged) return input.previous.sharedClientName ?? null;
  const sameUserOnly =
    input.metadata.autoRegistered === "local" && input.metadata.onlySameUser === "true";
  if (!sameUserOnly) return null;
  const callerName =
    input.actor.sourceId === input.previous.source.id
      ? normalizeClientName(input.actor.clientName)
      : undefined;
  return callerName ?? input.previous.sharedClientName ?? null;
}

function normalizeDeviceRemark(remark: string | null): string | null {
  const normalized = remark?.trim() ?? "";
  return normalized.length > 0 ? normalized : null;
}

const ACCEPTANCE_RETRY_BASE_MS = 1500;
const ACCEPTANCE_RETRY_MAX_MS = 30_000;

function acceptanceRetryDelayMs(failures: number): number {
  return Math.min(ACCEPTANCE_RETRY_BASE_MS * 2 ** failures, ACCEPTANCE_RETRY_MAX_MS);
}

const terminalFailures = new Set([
  "server_id_mismatch",
  "self_host",
  "duplicate_host",
  "authentication_failed",
]);

function connectionFailure(error: unknown, authenticationFailed: boolean): HostSummary["error"] {
  if (error instanceof HostError) return { code: error.code, message: error.message };
  if (authenticationFailed)
    return {
      code: "authentication_failed",
      message: "Host rejected the credentials. Replace the connection credentials.",
    };
  return null;
}
