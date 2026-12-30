import { describe, expect, test } from "vitest";
import pino from "pino";
import { PluginService } from "./index.js";
import type { DaemonConfigStore } from "../daemon-config-store.js";
import { createStub } from "../test-utils/class-mocks.js";

function configStore(): DaemonConfigStore {
  return createStub<DaemonConfigStore>({ get: () => ({ pluginsEnabled: true }) });
}

describe("plugin service lifecycle registry", () => {
  test("keeps an empty catalog stable and recovers through stopAllPlugins", async () => {
    const service = new PluginService(pino({ level: "silent" }), configStore(), "0.22.4");

    expect(service.catalog()).toEqual([]);
    await service.stopAllPlugins();
    expect(service.catalog()).toEqual([]);
  });
});
