import type { PairingRole } from "@getpaseo/protocol/agent-actor";
import { normalizeClientName } from "@getpaseo/protocol/agent-actor";
import { resolveHostRole, type HostProfile } from "@/types/host-connection";

export interface HostClientIdentity {
  clientName: string | null;
  clientRole: PairingRole | null;
  /** True when the daemon answered with its live identity rather than the host profile fallback. */
  authoritative: boolean;
}

export function resolveHostClientIdentity(input: {
  host: Pick<HostProfile, "clientName" | "role"> | null | undefined;
  daemon: { clientName?: string | null; clientRole?: PairingRole | null } | null | undefined;
}): HostClientIdentity {
  if (input.daemon?.clientRole !== undefined) {
    return {
      clientName: normalizeClientName(input.daemon.clientName) ?? null,
      clientRole: input.daemon.clientRole,
      authoritative: true,
    };
  }

  return {
    clientName: normalizeClientName(input.host?.clientName) ?? null,
    clientRole: input.host ? resolveHostRole(input.host) : null,
    authoritative: false,
  };
}

export function formatHostClientIdentityLabel(
  identity: Pick<HostClientIdentity, "clientName" | "clientRole">,
  adminLabel: string,
): string | null {
  if (!identity.clientName) return null;
  return identity.clientRole === "admin"
    ? `${identity.clientName} · ${adminLabel}`
    : identity.clientName;
}

export function canShowHostTeam(
  identity: Pick<HostClientIdentity, "clientName" | "clientRole">,
): boolean {
  return identity.clientName !== null && identity.clientRole === "admin";
}
