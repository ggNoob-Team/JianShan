import { createHostClient } from "@getpaseo/client/node";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

import { readDaemonInstance } from "../daemon-files.js";

export async function withAdminDaemonClient<T>(
  paseoHome: string,
  action: (client: DaemonClient) => Promise<T>,
): Promise<T> {
  const instance = await readDaemonInstance(paseoHome);
  if (!instance?.ownerEndpoint) {
    throw new Error("千岛湖 daemon 尚未提供本机管理端点");
  }
  const client = createHostClient(instance.ownerEndpoint, {
    clientId: "paseo-admin-sidecar",
    clientType: "cli",
    connectTimeoutMs: 5_000,
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    return await action(client);
  } finally {
    await client.close().catch(() => undefined);
  }
}
