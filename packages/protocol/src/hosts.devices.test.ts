import { describe, expect, test } from "vitest";
import {
  HostDeviceSummarySchema,
  HostSummarySchema,
  HostsDeviceRemarkSetRequestSchema,
  HostsDeviceRemarkSetResponseSchema,
  HostsDevicesListRequestSchema,
  HostsDevicesListResponseSchema,
} from "./hosts.js";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "./messages.js";

const summary = {
  registrationId: "hst_device",
  serverId: "srv_device",
  label: "Office Mac",
  source: { id: "client:owner:test", key: "srv_device" },
  metadata: { autoRegistered: "local" },
  enabled: true,
  status: "online" as const,
  targetDescription: "relay://relay.example/srv_device",
  lastOnlineAt: null,
  nextRetryAt: null,
  error: null,
};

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

  test("keeps remarks optional for legacy host and device payloads", () => {
    expect(HostSummarySchema.parse(summary)).toEqual(summary);
    expect(HostSummarySchema.parse({ ...summary, remark: "Office Mac" }).remark).toBe("Office Mac");

    const device = {
      registrationId: "hst_device",
      serverId: "srv_device",
      sourceKey: "srv_device",
      name: "Office Mac",
      status: "online" as const,
      activityKnown: true,
      activeAgentCount: 0,
      activeControlSessionCount: 0,
      lastOnlineAt: null,
      error: null,
    };
    expect(HostDeviceSummarySchema.parse(device)).toEqual(device);
    expect(HostDeviceSummarySchema.parse({ ...device, remark: "Design machine" }).remark).toBe(
      "Design machine",
    );
  });

  test("parses admin device remark updates and clearing", () => {
    const request = {
      type: "hosts.devices.remark.set.request" as const,
      requestId: "remark-1",
      registrationId: "hst_device",
      remark: "Design machine",
    };
    const cleared = { ...request, requestId: "remark-2", remark: null };
    const response = {
      type: "hosts.devices.remark.set.response" as const,
      payload: { requestId: "remark-1", registrationId: "hst_device", remark: "Design machine" },
    };
    const clearedResponse = {
      type: "hosts.devices.remark.set.response" as const,
      payload: { requestId: "remark-2", registrationId: "hst_device", remark: null },
    };

    expect(HostsDeviceRemarkSetRequestSchema.parse(request)).toEqual(request);
    expect(HostsDeviceRemarkSetRequestSchema.parse(cleared)).toEqual(cleared);
    expect(HostsDeviceRemarkSetResponseSchema.parse(response)).toEqual(response);
    expect(HostsDeviceRemarkSetResponseSchema.parse(clearedResponse)).toEqual(clearedResponse);
    expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
    expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
    expect(
      HostsDeviceRemarkSetRequestSchema.safeParse({ ...request, remark: "x".repeat(257) }).success,
    ).toBe(false);
  });
});
