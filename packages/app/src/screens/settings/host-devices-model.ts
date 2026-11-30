import type { HostDeviceSummary } from "@getpaseo/protocol/hosts";

export type HostDeviceConnectivity = "online" | "connecting" | "offline";
export type HostDeviceBackgroundState = "running" | "idle" | "stopped" | "unknown";

export function resolveHostDevicePresentation(
  device: Pick<
    HostDeviceSummary,
    "status" | "activityKnown" | "activeAgentCount" | "activeControlSessionCount"
  >,
): {
  connectivity: HostDeviceConnectivity;
  background: HostDeviceBackgroundState;
} {
  let connectivity: HostDeviceConnectivity;
  if (device.status === "online") connectivity = "online";
  else if (device.status === "connecting") connectivity = "connecting";
  else connectivity = "offline";

  let background: HostDeviceBackgroundState;
  if (device.status !== "online") {
    background = device.status === "connecting" ? "unknown" : "stopped";
  } else if (!device.activityKnown) {
    background = "unknown";
  } else if (device.activeAgentCount > 0 || device.activeControlSessionCount > 0) {
    background = "running";
  } else {
    background = "idle";
  }
  return {
    connectivity,
    background,
  };
}
