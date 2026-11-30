import { expect, test } from "../support/fixtures";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { getServerId } from "../support/helpers/server-id";
import { buildSettingsHostSectionRoute } from "../../src/utils/host-routes";

interface HostControl {
  connect(): Promise<void>;
  close(): Promise<void>;
  addHost(input: {
    connection: string;
    label?: string;
    metadata?: Record<string, string>;
    sourceKey?: string;
  }): Promise<unknown>;
}

test("device list renders devices that allowed this host to use them", async ({
  page,
  withWorkspace,
}) => {
  const control = await connectDaemonClient<HostControl>({ clientIdPrefix: "host-devices" });
  try {
    await control.addHost({
      connection: "127.0.0.1:1",
      label: "Windows workstation",
      metadata: { autoRegistered: "local" },
      sourceKey: "srv_windows_e2e",
    });
    await control.addHost({
      connection: "127.0.0.1:2",
      label: "Manual host",
    });

    const workspace = await withWorkspace({
      prefix: "host-devices-",
      title: "dream/host-devices",
    });
    await workspace.navigateTo();
    await page.goto(buildSettingsHostSectionRoute(getServerId(), "devices"));

    await expect(page.getByTestId("host-devices-list")).toBeVisible({ timeout: 30_000 });
    const deviceRow = page.locator('[data-testid^="host-device-row-"]').first();
    await expect(deviceRow).toContainText("Windows workstation");
    await expect(deviceRow).toContainText("Online");
    await expect(deviceRow).toContainText("Background program");
    await expect(page.getByText("Manual host", { exact: true })).toHaveCount(0);
  } finally {
    await control.close().catch(() => undefined);
  }
});
