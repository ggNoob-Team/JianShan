import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { openSettings } from "../support/helpers/app";
import { expectComposerVisible } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { clickSettingsBackToWorkspace, openSettingsSection } from "../support/helpers/settings";

const STYLE_OPTIONS = [
  { value: "classic", label: "Classic" },
  { value: "minimal", label: "Minimal" },
  { value: "tonal", label: "Tonal" },
  { value: "accent", label: "Accent" },
  { value: "editorial", label: "Editorial" },
  { value: "terminal", label: "Terminal" },
  { value: "midnight", label: "Midnight" },
] as const;

async function selectUserMessageStyle(page: Page, label: string): Promise<void> {
  const row = page.getByTestId("user-message-style-select");
  await row.getByRole("button").click();
  const option = page.getByRole("menuitem", { name: label, exact: true });
  await expect(option).toBeVisible();
  await option.click();
  await expect(option).toHaveCount(0);
}

function readBoxShadow(locator: Locator): Promise<string> {
  return locator.evaluate((element) => getComputedStyle(element).boxShadow);
}

function readStoredUserMessageStyle(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    const raw = localStorage.getItem("@paseo:app-settings");
    if (!raw) return undefined;
    return (JSON.parse(raw) as { userMessageStyle?: string }).userMessageStyle;
  });
}

test("switches every bubble style in chat settings with a live preview", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/settings");
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await openSettingsSection(page, "chat");

  const row = page.getByTestId("user-message-style-select");
  const preview = page.getByTestId("user-message-style-preview");
  const previewBubble = page.getByTestId("user-message-style-preview-bubble");
  await expect(row).toBeVisible();
  await expect(row.getByRole("button")).toHaveAccessibleName("Message bubble style: Minimal");
  await expect(preview).toBeVisible();
  await expect(previewBubble).toHaveAttribute("data-user-message-bubble-style", "minimal");
  await expect(previewBubble).toHaveAttribute("data-user-message-bubble-color-scheme", "light");
  await expect.poll(() => readBoxShadow(previewBubble)).toBe("none");

  for (const { value, label } of STYLE_OPTIONS) {
    await selectUserMessageStyle(page, label);
    await expect(previewBubble).toHaveAttribute("data-user-message-bubble-style", value);
    await expect(row.getByRole("button")).toHaveAccessibleName(`Message bubble style: ${label}`);
    await expect.poll(() => readStoredUserMessageStyle(page)).toBe(value);

    if (value === "classic" || value === "accent" || value === "midnight") {
      await expect.poll(() => readBoxShadow(previewBubble)).not.toBe("none");
    } else {
      await expect.poll(() => readBoxShadow(previewBubble)).toBe("none");
    }

    await expect(preview.getByTestId("user-message-bubble-tonal-fill")).toHaveCount(
      value === "tonal" ? 1 : 0,
    );
    await expect(preview.getByTestId("user-message-bubble-rail")).toHaveCount(
      value === "editorial" ? 1 : 0,
    );
    if (value === "terminal") {
      await expect(previewBubble).toContainText("›");
    }
  }

  const lightScreenshot = testInfo.outputPath("message-bubbles-settings-light.png");
  await page.screenshot({ path: lightScreenshot, fullPage: true });
  await testInfo.attach("message-bubbles-settings-light", {
    path: lightScreenshot,
    contentType: "image/png",
  });

  await page.reload();
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await expect(page.getByTestId("user-message-style-preview-bubble")).toHaveAttribute(
    "data-user-message-bubble-style",
    "midnight",
  );
  await expect(
    page.getByTestId("user-message-style-select").getByRole("button"),
  ).toHaveAccessibleName("Message bubble style: Midnight");

  await page.evaluate(() => {
    const key = "@paseo:app-settings";
    const current = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
    localStorage.setItem(
      key,
      JSON.stringify({ ...current, theme: "claude", userMessageStyle: "accent" }),
    );
  });
  await page.reload();

  const darkPreviewBubble = page.getByTestId("user-message-style-preview-bubble");
  const darkPreviewText = darkPreviewBubble.getByText("Changes apply immediately in chat.", {
    exact: true,
  });
  await expect(darkPreviewBubble).toHaveAttribute("data-user-message-bubble-style", "accent");
  await expect(darkPreviewBubble).toHaveAttribute("data-user-message-bubble-color-scheme", "dark");
  await expect(darkPreviewBubble).toHaveCSS("background-color", "rgb(232, 154, 127)");
  await expect(darkPreviewText).toHaveCSS("color", "rgb(31, 31, 30)");

  const darkScreenshot = testInfo.outputPath("message-bubbles-settings-dark.png");
  await page.screenshot({ path: darkScreenshot, fullPage: true });
  await testInfo.attach("message-bubbles-settings-dark", {
    path: darkScreenshot,
    contentType: "image/png",
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("settings-detail-pane")).toHaveCount(0);
  const mobilePreview = page.getByTestId("user-message-style-preview");
  const mobileBubble = page.getByTestId("user-message-style-preview-bubble");
  await expect(mobilePreview).toBeVisible();
  await mobilePreview.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await expect.poll(async () => (await mobileBubble.boundingBox())?.width ?? 0).toBeGreaterThan(0);
  const bubbleBox = await mobileBubble.boundingBox();
  expect(bubbleBox).not.toBeNull();
  expect(bubbleBox!.x).toBeGreaterThanOrEqual(0);
  expect(bubbleBox!.x + bubbleBox!.width).toBeLessThanOrEqual(390);
  const horizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(horizontalOverflow).toBeLessThanOrEqual(0);
  const mobileScreenshot = testInfo.outputPath("message-bubbles-settings-mobile.png");
  await page.screenshot({ path: mobileScreenshot, fullPage: true });
  await testInfo.attach("message-bubbles-settings-mobile", {
    path: mobileScreenshot,
    contentType: "image/png",
  });
});

test("applies Terminal in chat, copies without the prefix, and restores Classic shadow", async ({
  page,
  context,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.emulateMedia({ colorScheme: "light" });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);

  const prompt = "Keep this user message intact when copying.";
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "message-bubble-style-",
    title: "Message bubble styles",
    initialPrompt: prompt,
    clientName: "E2E Seed",
  });

  try {
    await agent.client.waitForFinish(agent.agentId, 30_000);
    await openAgentRoute(page, agent);
    await expectComposerVisible(page);

    const userMessage = page.getByTestId("user-message").filter({ hasText: prompt });
    const bubble = userMessage.getByTestId("user-message-bubble");
    await expect(bubble).toBeVisible();
    await expect(bubble).toHaveAttribute("data-user-message-bubble-style", "minimal");
    await expect(bubble).toHaveAttribute("data-user-message-bubble-color-scheme", "light");
    await expect.poll(() => readBoxShadow(bubble)).toBe("none");

    await openSettings(page);
    await openSettingsSection(page, "chat");
    await selectUserMessageStyle(page, "Terminal");
    await expect(page.getByTestId("user-message-style-preview-bubble")).toHaveAttribute(
      "data-user-message-bubble-style",
      "terminal",
    );
    await clickSettingsBackToWorkspace(page);

    await expect(userMessage).toBeVisible();
    await expect(bubble).toHaveAttribute("data-user-message-bubble-style", "terminal");
    await expect(bubble).toContainText("›");
    const messageText = bubble.getByText(prompt, { exact: true });
    await expect(messageText).toBeVisible();
    const fontFamily = await messageText.evaluate(
      (element) => getComputedStyle(element).fontFamily,
    );
    expect(fontFamily).toMatch(/monospace|Menlo|Consolas/i);

    const terminalScreenshot = testInfo.outputPath("message-bubbles-chat-terminal.png");
    await userMessage.screenshot({ path: terminalScreenshot });
    await testInfo.attach("message-bubbles-chat-terminal", {
      path: terminalScreenshot,
      contentType: "image/png",
    });

    await messageText.hover();
    const copyButton = userMessage.getByRole("button", { name: "Copy message", exact: true });
    await expect(copyButton).toBeVisible();
    await copyButton.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(prompt);

    await page.reload();
    await expectComposerVisible(page);
    const reloadedMessage = page.getByTestId("user-message").filter({ hasText: prompt });
    const reloadedBubble = reloadedMessage.getByTestId("user-message-bubble");
    await expect(reloadedBubble).toHaveAttribute("data-user-message-bubble-style", "terminal");
    await expect(reloadedBubble).toContainText("›");

    await openSettings(page);
    await openSettingsSection(page, "chat");
    await selectUserMessageStyle(page, "Classic");
    await clickSettingsBackToWorkspace(page);

    await expect(reloadedBubble).toHaveAttribute("data-user-message-bubble-style", "classic");
    await expect.poll(() => readBoxShadow(reloadedBubble)).toContain("0.24");
    await expect(reloadedBubble).toHaveCSS("border-top-width", "1px");

    const classicScreenshot = testInfo.outputPath("message-bubbles-chat-classic.png");
    await reloadedMessage.screenshot({ path: classicScreenshot });
    await testInfo.attach("message-bubbles-chat-classic", {
      path: classicScreenshot,
      contentType: "image/png",
    });
  } finally {
    await agent.cleanup();
  }
});
