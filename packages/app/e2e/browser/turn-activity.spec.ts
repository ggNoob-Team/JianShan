import type { Page } from "@playwright/test";
import { test, expect } from "../support/fixtures";
import { expectComposerVisible } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

const COMMAND = "node scripts/simulate-stream-burst.mjs";
const OUTPUT = "[burst] tick 1 userIsAtBottom=true";
const REASONING = "Need to find the scroll container, the layout effect";
const INTRO = "I'll take a look at the scroll anchor behavior";
const COMMENTARY = "Now I have a clearer picture";

async function expectCollapsedActivity(page: Page) {
  const summary = page.getByTestId("turn-summary");
  await expect(summary).toHaveCount(1);
  const toggle = summary.getByRole("button");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toContainText(/Worked for \d/);
  await expect(toggle).toContainText(/ran [1-9]\d* commands?/i);
  await expect(page.getByTestId("tool-call-badge")).toHaveCount(0);
  await expect(page.getByTestId("tool-call-group")).toHaveCount(0);
  await expect(page.getByText("Thinking", { exact: true })).toHaveCount(0);
  await expect(page.getByText(REASONING, { exact: false })).toHaveCount(0);
  await expect(page.getByText(OUTPUT, { exact: false })).toHaveCount(0);
  return toggle;
}

test("collapses a completed turn and expands its process in order", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "turn-activity-",
    title: "Turn activity",
    model: "ten-second-stream",
  });

  try {
    await openAgentRoute(page, { workspaceId: agent.workspaceId, agentId: agent.agentId });
    await expectComposerVisible(page);
    await agent.client.sendAgentMessage(agent.agentId, "Review the scroll behavior.");
    await agent.client.waitForFinish(agent.agentId, 60_000);

    await expect(page.getByText("(end of synthetic stream)", { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByTestId("turn-working-indicator")).toHaveCount(0);

    const toggle = await expectCollapsedActivity(page);
    const commandCount = Number((await toggle.textContent())?.match(/ran (\d+) commands?/i)?.[1]);
    expect(commandCount).toBeGreaterThan(0);
    const completedTime = page.getByTestId("turn-completed-timestamp");
    await expect(completedTime).toBeVisible();
    await expect(completedTime).toHaveText(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
    const screenshotPath = testInfo.outputPath("completed-turn-timestamp.png");
    await page.screenshot({ path: screenshotPath });
    await testInfo.attach("completed-turn-timestamp", {
      path: screenshotPath,
      contentType: "image/png",
    });

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const timeline = page.getByTestId("agent-chat-scroll");
    await expect(timeline.getByText(INTRO, { exact: false }).first()).toBeVisible();
    await expect(timeline.getByText(COMMENTARY, { exact: false }).first()).toBeVisible();
    // Opening a turn reveals its individual tools, not a second layer of groups.
    // Thinking is an independently closed row until the reader opens it.
    await expect(timeline.getByTestId("tool-call-group")).toHaveCount(0);
    const tools = timeline.getByTestId("tool-call-badge");
    const thinking = tools
      .filter({ hasText: /^Thinking/ })
      .first()
      .getByRole("button")
      .first();
    await expect(thinking).toHaveAttribute("aria-expanded", "false");
    await expect(timeline.getByText(REASONING, { exact: false })).toHaveCount(0);
    const commands = tools.filter({ hasText: COMMAND });
    await expect(commands).toHaveCount(commandCount);
    const commandRow = commands.first();
    await expect(commandRow).toContainText("Shell");
    const commandToggle = commandRow.getByRole("button").first();
    await expect(commandToggle).toHaveAttribute("aria-expanded", "false");

    // The cycle repeats until the timer ends, so verify order within the first cycle.
    const order = await timeline
      .locator('[data-testid="assistant-message"], [data-testid="tool-call-badge"]')
      .allTextContents();
    const intro = order.findIndex((text) => text.includes(INTRO));
    const read = order.findIndex((text) => text.includes("conversation-list.tsx"));
    const commentary = order.findIndex((text) => text.includes(COMMENTARY));
    const command = order.findIndex((text) => text.includes(COMMAND));
    const answer = order.findIndex((text) => text.includes("(end of synthetic stream)"));
    expect(intro).toBe(0);
    expect(read).toBeGreaterThan(intro);
    expect(commentary).toBeGreaterThan(read);
    expect(command).toBeGreaterThan(commentary);
    expect(answer).toBeGreaterThan(command);

    await commandRow.hover();
    const copyCommandButton = commandRow.getByTestId("tool-call-copy-command");
    await expect(copyCommandButton).toBeVisible();
    await copyCommandButton.click();
    await expect(copyCommandButton).toHaveAttribute("aria-label", "Copied");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(COMMAND);
    await expect(commandToggle).toHaveAttribute("aria-expanded", "false");
    await expect(timeline).not.toContainText(OUTPUT);
    await commandToggle.click();
    await expect(commandRow).toContainText(OUTPUT);
    await expect(commandToggle).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expectCollapsedActivity(page);
    await expect(completedTime).toBeVisible();
  } finally {
    await agent.cleanup();
  }
});

test("keeps completed turns collapsed after a reload", async ({ page }) => {
  test.setTimeout(150_000);
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "turn-activity-reload-",
    title: "Turn activity reload",
    model: "ten-second-stream",
  });

  try {
    await openAgentRoute(page, { workspaceId: agent.workspaceId, agentId: agent.agentId });
    await expectComposerVisible(page);
    await agent.client.sendAgentMessage(agent.agentId, "Review the scroll behavior.");
    await agent.client.waitForFinish(agent.agentId, 60_000);
    await expect(page.getByText("(end of synthetic stream)", { exact: true })).toBeVisible({
      timeout: 60_000,
    });

    await page.reload();
    await expectComposerVisible(page);
    await expect(page.getByText("(end of synthetic stream)", { exact: true })).toBeVisible({
      timeout: 60_000,
    });

    await expectCollapsedActivity(page);

    // Scrolling into older rows must not reveal an unfolded process either.
    await page.mouse.move(700, 400);
    await page.mouse.wheel(0, -4000);
    await expect(page.getByTestId("turn-summary")).toBeInViewport();
    await expectCollapsedActivity(page);
  } finally {
    await agent.cleanup();
  }
});
