import { expect, test } from "../support/fixtures";
import type { Page } from "@playwright/test";
import { openAddProjectFlow, addProjectFlow } from "../support/helpers/add-project-flow";
import { installUsageReportsFixture } from "../support/helpers/usage-reports";
import {
  claudeAndCodexReports,
  expectPinnedUsage,
  openCompactSidebar,
  expectCompactSidebarOpen,
} from "../support/helpers/usage-sidebar-item";
import { createMockIdleAgent } from "../support/helpers/archive-tab";
import { gotoAppShell } from "../support/helpers/app";
import { gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";
import { openPhoneMoreSheet, phoneMoreRow } from "../support/helpers/phone-sidebar";
import {
  LEGACY_PLUGIN_ID,
  SHOWCASE_PLUGIN_ID,
  approveSidebarPluginsInUi,
  installSidebarPlugins,
} from "../support/helpers/plugin-sidebar-items";
import {
  expectFooterIconRow,
  expectFooterSeparator,
  hoverFooterAddProject,
  footerScreenshot,
  expectFooterItemHidden,
  expectFooterOrder,
  expectFooterSettingsKeys,
  expectSidebarItemHidden,
  expectSidebarNavSettingsOrder,
  expectSidebarNavSettingsRow,
  expectSidebarOrder,
  leaveSettings,
  moveFooterItemUp,
  moveSidebarNavItemUp,
  openSidebarNavSettings,
  seedSidebarFooterPreferences,
  seedSidebarNavPreferences,
  setFooterItemVisible,
  setSidebarNavItemVisible,
} from "../support/helpers/sidebar-nav-settings";

function leftSidebarHandle(page: Page) {
  return page.getByTestId("left-sidebar-resize-handle").filter({ visible: true }).first();
}

function readSidebarBoundary(page: Page): Promise<number> {
  return leftSidebarHandle(page).evaluate((element) => element.getBoundingClientRect().right);
}

function readSidebarGripOpacity(page: Page): Promise<number> {
  return page
    .getByTestId("left-sidebar-resize-handle-grip")
    .filter({ visible: true })
    .first()
    .evaluate((element) => Number(getComputedStyle(element).opacity));
}

async function expectSidebarGripHidden(page: Page): Promise<void> {
  await expect.poll(() => readSidebarGripOpacity(page)).toBe(0);
}

async function expectSidebarGripVisible(page: Page): Promise<void> {
  await expect.poll(() => readSidebarGripOpacity(page)).toBeGreaterThan(0);
}

async function narrowSidebarWithTouch(
  page: Page,
  onTouchStart?: () => Promise<void>,
): Promise<void> {
  const bounds = await leftSidebarHandle(page).boundingBox();
  if (!bounds) throw new Error("Left sidebar resize handle has no bounds");
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    await onTouchStart?.();
    for (let distance = 10; distance <= 90; distance += 10) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x - distance, y }],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await cdp.detach();
  }
}

test.describe("Left sidebar resizing on a wide touch screen", () => {
  test.use({ viewport: { width: 900, height: 960 }, isMobile: true, hasTouch: true });

  test("reveals an elongated grab handle while pressed and remembers the dragged width", async ({
    page,
  }, testInfo) => {
    const workspace = await seedWorkspace({ repoPrefix: "left-sidebar-touch-resize-" });
    try {
      await gotoWorkspace(page, workspace.workspaceId);
      await expect(leftSidebarHandle(page)).toBeVisible();
      expect(
        await page.evaluate(() => window.matchMedia("(hover: hover) and (pointer: fine)").matches),
      ).toBe(false);
      await expectSidebarGripHidden(page);
      const handleBounds = await leftSidebarHandle(page).boundingBox();
      if (!handleBounds) throw new Error("Left sidebar resize handle has no bounds");
      expect(handleBounds.height).toBeGreaterThanOrEqual(160);
      const initialBoundary = await readSidebarBoundary(page);

      await narrowSidebarWithTouch(page, async () => {
        await expectSidebarGripVisible(page);
      });
      await expect.poll(() => readSidebarBoundary(page)).toBeLessThan(initialBoundary - 50);
      const resizedBoundary = await readSidebarBoundary(page);
      await expectSidebarGripHidden(page);

      await page.reload();
      await expect.poll(() => readSidebarBoundary(page)).toBeCloseTo(resizedBoundary, 0);
      await page.setViewportSize({ width: 390, height: 960 });
      await expect(leftSidebarHandle(page)).toHaveCount(0);
      await page.setViewportSize({ width: 900, height: 960 });
      await expect.poll(() => readSidebarBoundary(page)).toBeCloseTo(resizedBoundary, 0);
      await expectSidebarGripHidden(page);
      await page.screenshot({ path: testInfo.outputPath("wide-touch-sidebar-resized.png") });
    } finally {
      await workspace.cleanup();
    }
  });
});

async function showDeveloperToast(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.getElementById("error-toast")?.remove();
    const toast = document.createElement("div");
    toast.id = "error-toast";
    toast.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:white";
    // Expo renders its unnamed dismiss button in an open shadow root.
    const button = document.createElement("button");
    button.style.cssText = "width:24px;height:24px";
    button.addEventListener("click", () => toast.remove());
    toast.attachShadow({ mode: "open" }).appendChild(button);
    document.body.appendChild(toast);
  });
}

test("developer toasts leave concurrent sidebar layout checks uninterrupted", async ({ page }) => {
  await gotoAppShell(page);
  await showDeveloperToast(page);
  await expect(page.locator('[data-testid="sidebar-search"]:visible')).toBeVisible();
  await expect(page.locator('[data-testid="sidebar-global-new-workspace"]:visible')).toBeVisible();
  await expectFooterIconRow(page, { usageIcon: false });
  await expect(page.locator("#error-toast")).toBeHidden();
});

test("Usage is offered once: as the Usage item, or while it is off as the footer icon or a More row on a phone", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await installUsageReportsFixture(page, { lists: [() => claudeAndCodexReports()] });
  await seedSidebarFooterPreferences(page, [
    { key: "add-project", visible: false },
    { key: "usage", visible: true },
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAppShell(page);
  await expectPinnedUsage(page, ["31% 5h", "54% wk", "7% 5h", "12% wk"]);
  await expectFooterIconRow(page, { usageIcon: false });
  await expectFooterSeparator(page, true);
  await footerScreenshot(page, "footer-desktop-with-rows");
  await hoverFooterAddProject(page);
  await footerScreenshot(page, "footer-desktop-add-project-tooltip");
  await openAddProjectFlow(page);
  await page.keyboard.press("Escape");
  await expect(addProjectFlow(page)).toBeHidden();
  await openSidebarNavSettings(page);
  await expectFooterSettingsKeys(page, ["usage"]);
  await setFooterItemVisible(page, "usage", false);
  await leaveSettings(page);
  await expectFooterSeparator(page, false);
  await expectFooterIconRow(page, { usageIcon: true });
  await footerScreenshot(page, "footer-desktop-without-rows");
  await page.setViewportSize({ width: 390, height: 844 });
  await openCompactSidebar(page);
  await expect(page.locator('[data-testid="sidebar-usage"]:visible')).toHaveCount(0);
  await openPhoneMoreSheet(page);
  await expect(phoneMoreRow(page, "Usage")).toBeVisible();
  await footerScreenshot(page, "more-compact-without-usage-item");
  await openAddProjectFlow(page);
  await page.keyboard.press("Escape");
  await expect(addProjectFlow(page)).toBeHidden();
  await expectCompactSidebarOpen(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSidebarNavSettings(page);
  await setFooterItemVisible(page, "usage", true);
  await leaveSettings(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openCompactSidebar(page);
  await expectCompactSidebarOpen(page);
  await expect(page.locator('[data-testid="sidebar-usage"]:visible')).toHaveCount(1);
  await expectPinnedUsage(page, ["31% 5h", "54% wk", "7% 5h", "12% wk"]);
  await openPhoneMoreSheet(page);
  await expect(phoneMoreRow(page, "Usage")).toHaveCount(0);
  await expect(page.locator('[data-testid="sidebar-usage"]:visible')).toHaveCount(1);
  await footerScreenshot(page, "more-compact-with-usage-item");
});

test.describe("Sidebar items in Appearance settings", () => {
  test("lists all built-in rows for ordering alongside the fixed sidebar controls", async ({
    page,
  }) => {
    await gotoAppShell(page);

    await expect(page.locator('[data-testid="sidebar-search"]:visible')).toBeVisible();
    await expect(
      page.locator('[data-testid="sidebar-global-new-workspace"]:visible'),
    ).toBeVisible();
    await expect(page.locator('[data-testid="sidebar-schedules"]:visible')).toBeVisible();
    for (const key of [
      "shortcut-new-workspace",
      "sessions",
      "shortcut-search",
      "shortcut-schedules",
      "recent",
      "notes",
      "quick-input",
    ]) {
      await expect(page.getByTestId(`sidebar-${key}`)).toBeVisible();
    }
    await expect(page.locator('[data-testid="sidebar-nav-drag-strip"]:visible')).toHaveCount(0);
    await expect(page.locator('[data-testid="sidebar-nav-separator"]:visible')).toHaveCount(1);

    await openSidebarNavSettings(page);
    await expect(page.getByTestId("sidebar-nav-section-shortcuts-info")).toHaveAccessibleName(
      "About Header",
    );
    await expectSidebarNavSettingsOrder(page, [
      "new-workspace",
      "history",
      "search",
      "schedules",
      "recent",
      "notes",
      "quick-input",
    ]);
    await expect(page.getByTestId("sidebar-nav-section-header")).toHaveCount(0);
    await expect(page.getByTestId("sidebar-nav-section-footer")).toBeVisible();
    await moveSidebarNavItemUp(page, "history");
    await setSidebarNavItemVisible(page, "search", false, "Search");
    await leaveSettings(page);
    await page.reload();
    await expect(page.getByTestId("sidebar-sessions")).toBeVisible();
    await expect(page.getByTestId("sidebar-shortcut-search")).toHaveCount(0);
    await expect(page.getByTestId("sidebar-search")).toBeVisible();
    await openSidebarNavSettings(page);
    await expectSidebarNavSettingsOrder(page, ["history", "new-workspace", "search"]);
    await page.setViewportSize({ width: 390, height: 844 });
    await expectSidebarNavSettingsOrder(page, ["history", "new-workspace", "search"]);
    await expectSidebarNavSettingsRow(page, { key: "search", label: "Search", visible: false });
  });

  test("lists the restored navigation and Usage switch in Chinese on desktop and phone", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const key = "@paseo:app-settings";
      const settings = JSON.parse(localStorage.getItem(key) ?? "{}");
      localStorage.setItem(key, JSON.stringify({ ...settings, language: "zh-CN" }));
    });
    await page.setViewportSize({ width: 1512, height: 950 });
    await page.goto("/settings/sidebar");
    const header = page.getByTestId("sidebar-nav-section-shortcuts");
    for (const label of ["新建工作区", "历史", "搜索", "计划", "最近", "笔记", "快速输入"]) {
      await expect(header.getByRole("switch", { name: label, exact: true })).toBeChecked();
    }
    await footerScreenshot(page, "sidebar-settings-zh");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(header.getByRole("switch", { name: "历史", exact: true })).toBeChecked();
    await expect(page.getByTestId("sidebar-nav-section-summary")).toBeVisible();
    await footerScreenshot(page, "sidebar-settings-phone-zh");
    await setSidebarNavItemVisible(page, "usage", false, "使用情况");
    await page.setViewportSize({ width: 1512, height: 950 });
    await expect(
      page.getByTestId("sidebar-nav-section-footer").getByRole("switch", { name: "使用情况" }),
    ).not.toBeChecked();
  });

  test("opens Search, Schedules and New workspace from the configurable rows", async ({ page }) => {
    await gotoAppShell(page);
    await page.getByTestId("sidebar-shortcut-search").click();
    await expect(page.getByTestId("command-center-panel")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("command-center-panel")).not.toBeVisible();
    await page.getByTestId("sidebar-shortcut-schedules").click();
    await expect(page).toHaveURL(/\/schedules$/);
    await page.getByTestId("sidebar-shortcut-new-workspace").click();
    await expect(page).toHaveURL(/\/new(\?|$)/);
  });

  test("opens searchable History and returns to the selected session", async ({ page }) => {
    const workspace = await seedWorkspace({
      repoPrefix: "sidebar-history-",
      clientName: "测试角色",
    });
    try {
      const agent = await createMockIdleAgent(workspace.client, {
        cwd: workspace.workspaceDirectory,
        workspaceId: workspace.workspaceId,
        title: "Sidebar history regression",
      });
      await gotoWorkspace(page, workspace.workspaceId);
      await page.getByTestId("sidebar-sessions").click();
      await expect(page).toHaveURL(/\/sessions$/);
      const search = page.getByTestId("sessions-search-input");
      await search.fill("nosuchsessionxyz");
      await expect(page.getByTestId("sessions-empty")).toBeVisible();
      await search.fill(agent.title);
      await page
        .getByTestId("sessions-list")
        .getByRole("button")
        .filter({ hasText: agent.title })
        .click();
      await expect(page.getByTestId(`workspace-tab-agent_${agent.id}`)).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await openCompactSidebar(page);
      await page.getByTestId("sidebar-sessions").click();
      await expect(page).toHaveURL(/\/sessions$/);
      await expect(page.getByTestId("sessions-list").getByText(agent.title)).toBeVisible();
    } finally {
      await workspace.cleanup();
    }
  });

  test("honors saved built-in visibility without removing fixed controls", async ({ page }) => {
    await seedSidebarNavPreferences(page, [
      { key: "new-workspace", visible: false },
      { key: "history", visible: true },
      { key: "search", visible: false },
      { key: "schedules", visible: false },
    ]);
    await gotoAppShell(page);

    await expect(page.locator('[data-testid="sidebar-settings"]:visible')).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.locator('[data-testid="sidebar-search"]:visible')).toBeVisible();
    await expect(
      page.locator('[data-testid="sidebar-global-new-workspace"]:visible'),
    ).toBeVisible();
    await expect(page.locator('[data-testid="sidebar-schedules"]:visible')).toBeVisible();
    for (const key of ["new-workspace", "search", "schedules"]) {
      await expect(page.getByTestId(`sidebar-shortcut-${key}`)).toHaveCount(0);
    }
    for (const key of ["sessions", "recent", "notes", "quick-input"]) {
      await expect(page.getByTestId(`sidebar-${key}`)).toBeVisible();
    }
    await expect(page.locator('[data-testid="sidebar-nav-drag-strip"]:visible')).toHaveCount(0);
    await expect(page.locator('[data-testid="sidebar-nav-separator"]:visible')).toHaveCount(1);
  });
});

test.describe("Sidebar plugin header items in Appearance settings", () => {
  const deploysKey = `plugin:${SHOWCASE_PLUGIN_ID}:deploys`;
  const entryKey = `plugin:${LEGACY_PLUGIN_ID}:entry`;
  const hiddenKey = `plugin:${LEGACY_PLUGIN_ID}:hidden`;
  let cleanup: () => Promise<void>;

  test.beforeEach(async () => {
    ({ cleanup } = await installSidebarPlugins());
  });

  test.afterEach(async () => {
    await cleanup();
  });

  test("owner reorders and hides plugin header rows", async ({ page }) => {
    test.setTimeout(120_000);
    await gotoAppShell(page);
    await approveSidebarPluginsInUi(page);

    await test.step("the Plugins card lists plugin items", async () => {
      await openSidebarNavSettings(page);
      await expect(page.getByTestId("sidebar-nav-section-header")).toContainText("Plugins");
      await expectSidebarNavSettingsRow(page, {
        key: deploysKey,
        label: "Deploys",
        visible: true,
      });
      await expectSidebarNavSettingsRow(page, {
        key: entryKey,
        label: "Legacy entry",
        visible: true,
      });
      await expectSidebarNavSettingsRow(page, {
        key: hiddenKey,
        label: "Legacy hidden",
        visible: true,
      });
    });

    await test.step("moving Legacy hidden above Legacy entry updates the sidebar", async () => {
      await expectSidebarNavSettingsOrder(page, [entryKey, hiddenKey]);
      await moveSidebarNavItemUp(page, hiddenKey);
      await expectSidebarNavSettingsOrder(page, [hiddenKey, entryKey]);
      await leaveSettings(page);
      await expectSidebarOrder(page, [hiddenKey, entryKey]);
      await expect(page.locator('[data-testid="sidebar-nav-separator"]:visible')).toHaveCount(1);
    });

    await test.step("turning Legacy entry off hides it and keeps across a reload", async () => {
      await openSidebarNavSettings(page);
      await setSidebarNavItemVisible(page, entryKey, false, "Legacy entry");
      await leaveSettings(page);
      await expectSidebarItemHidden(page, entryKey);
      await page.reload();
      await expect(page.locator('[data-testid="sidebar-settings"]:visible')).toBeVisible({
        timeout: 30_000,
      });
      await expectSidebarItemHidden(page, entryKey);
    });
  });
});

test.describe("Sidebar footer rows in Appearance settings", () => {
  const syncKey = `plugin:${SHOWCASE_PLUGIN_ID}:sync`;
  const brokenKey = `plugin:${SHOWCASE_PLUGIN_ID}:broken`;
  let cleanup: () => Promise<void>;

  test.beforeEach(async () => {
    ({ cleanup } = await installSidebarPlugins());
  });

  test.afterEach(async () => {
    await cleanup();
  });

  test("owner reorders and hides footer rows; the icon row stays fixed", async ({ page }) => {
    test.setTimeout(120_000);
    // The Usage item shows only with summary data.
    await installUsageReportsFixture(page, { lists: [() => claudeAndCodexReports()] });
    // Keys for the fixed footer icon buttons are ignored.
    await seedSidebarFooterPreferences(page, [
      { key: "usage", visible: true },
      { key: "help", visible: false },
      { key: "hosts", visible: false },
      { key: "import", visible: false },
    ]);
    await gotoAppShell(page);
    await approveSidebarPluginsInUi(page);

    await test.step("the Footer card lists only the footer rows", async () => {
      await openSidebarNavSettings(page);
      await expect(page.getByTestId("sidebar-nav-section-footer-info")).toHaveAccessibleName(
        "About Footer",
      );
      await expectFooterSettingsKeys(page, ["usage", syncKey, brokenKey]);
      await leaveSettings(page);
      await expectFooterOrder(page, ["usage", syncKey]);
      await expectFooterIconRow(page, { usageIcon: false });
      await expectFooterSeparator(page, true);
    });

    await test.step("moving Sync up and hiding the Usage item changes the rows", async () => {
      await openSidebarNavSettings(page);
      await moveFooterItemUp(page, syncKey);
      await setFooterItemVisible(page, "usage", false);
      await expectFooterSettingsKeys(page, [syncKey, "usage", brokenKey]);
      await leaveSettings(page);
      await expectFooterItemHidden(page, "usage");
      await expect(
        page.locator(`[data-testid="plugin-sidebar-footer-${SHOWCASE_PLUGIN_ID}-sync"]:visible`),
      ).toBeVisible();
      await expectFooterIconRow(page, { usageIcon: true });
      await expectFooterSeparator(page, true);
    });

    await test.step("the rows keep that shape across a reload", async () => {
      await page.reload();
      await expect(
        page.locator(`[data-testid="plugin-sidebar-footer-${SHOWCASE_PLUGIN_ID}-sync"]:visible`),
      ).toBeVisible({ timeout: 30_000 });
      await expectFooterItemHidden(page, "usage");
      await expectFooterIconRow(page, { usageIcon: true });
      await expectFooterSeparator(page, true);
      await openSidebarNavSettings(page);
      await expectFooterSettingsKeys(page, [syncKey, "usage", brokenKey]);
    });
  });
});
