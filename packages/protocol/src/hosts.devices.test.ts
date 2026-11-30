import { describe, expect, test } from "vitest";
import { HostsDevicesListRequestSchema, HostsDevicesListResponseSchema } from "./hosts.js";

describe("host device listing protocol", () => {
  test("parses a device list request", () => {
    expect(
      HostsDevicesListRequestSchema.parse({
        type: "hosts.devices.list.request",
        requestId: "devices-1",
      }),
    ).toEqual({ type: "hosts.devices.list.request", requestId: "devices-1" });
  });

  test("preserves device connectivity and daemon metadata", () => {
    const response = {
      type: "hosts.devices.list.response",
      payload: {
        requestId: "devices-1",
        devices: [
          {
            registrationId: "hst_device",
            serverId: "srv_device",
            sourceKey: "srv_device",
            name: "Windows workstation",
            status: "online",
            activityKnown: true,
            activeAgentCount: 1,
            activeControlSessionCount: 2,
            lastOnlineAt: "2026-11-30T03:00:00.000Z",
            error: null,
          },
        ],
      },
    } as const;

    expect(HostsDevicesListResponseSchema.parse(response)).toEqual(response);
  });

  test("parses device activity counts for a reachable host", () => {
    expect(
      HostsDevicesListResponseSchema.parse({
        type: "hosts.devices.list.response",
        payload: {
          requestId: "devices-activity",
          devices: [
            {
              registrationId: "hst_device",
              serverId: "srv_device",
              sourceKey: "srv_device",
              name: "Windows workstation",
              status: "online",
              activityKnown: true,
              activeAgentCount: 0,
              activeControlSessionCount: 1,
              lastOnlineAt: null,
              error: null,
            },
          ],
        },
      }).payload.devices[0],
    ).toMatchObject({
      activityKnown: true,
      activeAgentCount: 0,
      activeControlSessionCount: 1,
    });
  });
});
