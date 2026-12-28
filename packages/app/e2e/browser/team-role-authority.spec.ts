import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { getServerId } from "../support/helpers/server-id";
import { buildSettingsHostSectionRoute } from "../../src/utils/host-routes";

test("the daemon role restores the team entry and daemon settings identity", async ({
  page,
  withWorkspace,
}) => {
  const paseoHome = process.env.E2E_PASEO_HOME;
  if (!paseoHome) throw new Error("E2E_PASEO_HOME is not set");
  const now = new Date().toISOString();
  await mkdir(path.join(paseoHome, "admin"), { recursive: true });
  await writeFile(
    path.join(paseoHome, "admin", "roles.json"),
    `${JSON.stringify(
      [
        {
          id: "role_e2e_admin",
          name: "测试角色",
          role: "admin",
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        },
      ],
      null,
      2,
    )}\n`,
  );

  const workspace = await withWorkspace({
    prefix: "team-role-authority-",
    title: "dream/team-role-authority",
  });
  await workspace.navigateTo();
  await expect(page.getByTestId("sidebar-team")).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const raw = localStorage.getItem("@paseo:daemon-registry");
        return raw ? (JSON.parse(raw) as Array<{ role?: string }>)[0]?.role : undefined;
      }),
    )
    .toBe("admin");

  await page.goto(buildSettingsHostSectionRoute(getServerId(), "daemon"));
  await expect(page.getByTestId("host-page-client-role")).toHaveText(/测试角色 · (管理员|Admin)/, {
    timeout: 30_000,
  });
});
