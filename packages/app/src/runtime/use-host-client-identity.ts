import { useEffect, useMemo } from "react";
import { useFetchQuery } from "@/data/query";
import {
  useHostRuntimeClient,
  useHostRuntimeSnapshot,
  useHostMutations,
  useHosts,
} from "@/runtime/host-runtime";
import { resolveHostClientIdentity } from "@/runtime/host-client-identity";

const HOST_CLIENT_IDENTITY_STALE_TIME_MS = 15_000;
const HOST_CLIENT_IDENTITY_REFETCH_INTERVAL_MS = 60_000;

export function useHostClientIdentity(serverId: string | null | undefined) {
  const normalizedServerId = serverId ?? "";
  const hosts = useHosts();
  const { setHostClientIdentity } = useHostMutations();
  const host = useMemo(
    () => hosts.find((candidate) => candidate.serverId === normalizedServerId) ?? null,
    [hosts, normalizedServerId],
  );
  const client = useHostRuntimeClient(normalizedServerId);
  const snapshot = useHostRuntimeSnapshot(normalizedServerId);
  const supportsDaemonStatus =
    client?.getLastServerInfoMessage()?.features?.daemonStatusRpc === true;

  const query = useFetchQuery({
    queryKey: [
      "host-client-identity",
      normalizedServerId,
      snapshot?.clientGeneration ?? 0,
    ] as const,
    queryFn: () => client!.getDaemonStatus({ timeout: 5_000 }),
    dataShape: "value",
    enabled:
      Boolean(serverId) &&
      Boolean(client) &&
      supportsDaemonStatus &&
      snapshot?.connectionStatus === "online",
    staleTimeMs: HOST_CLIENT_IDENTITY_STALE_TIME_MS,
    gcTime: 5 * 60_000,
    refetchInterval: HOST_CLIENT_IDENTITY_REFETCH_INTERVAL_MS,
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const identity = useMemo(
    () => resolveHostClientIdentity({ host, daemon: query.data ?? null }),
    [host, query.data],
  );

  useEffect(() => {
    if (!identity.authoritative || !identity.clientName || !identity.clientRole) return;
    if (host?.clientName === identity.clientName && host.role === identity.clientRole) return;
    void setHostClientIdentity(host?.serverId ?? normalizedServerId, {
      clientName: identity.clientName,
      role: identity.clientRole,
    }).catch((error) => {
      console.warn(
        "[HostClientIdentity] Failed to sync the daemon role to the host profile",
        error,
      );
    });
  }, [host, identity, normalizedServerId, setHostClientIdentity]);

  return identity;
}
