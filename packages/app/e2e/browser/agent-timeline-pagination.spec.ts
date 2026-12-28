import { expect, test } from "../support/fixtures";
import {
  withSpokenTimeline,
  captureSpokenTimeline,
  reloadSpokenTimeline,
  expectSpokenTimelinePrompt,
  sendSpokenTimelinePrompt,
  expectStableHistoryStartGutter,
  expectTimelineAtHistoryStart,
  expectTimelinePromptCentered,
  expectTimelinePromptNotMounted,
  expectTimelinePromptPositionPreserved,
  expectTimelinePromptVisible,
  holdBootstrapTimelinePage,
  holdDaemonHydration,
  holdOlderHistoryPages,
  makeLoadedTimelineFitViewport,
  openAgentTimeline,
  rememberTimelineViewport,
  rememberTimelinePromptPosition,
  reloadAgentTimelineFromPersistedReplica,
  scrollTimelineUntilOlderHistoryIsReachable,
  scrollTimelinePromptIntoView,
  scrollTimelineToOldestLoadedEdge,
  scrollTimelineToNewestLoadedEdge,
  seedCompactToolHistoryTimeline,
  seedLongMockAgentTimeline,
  scrollThroughOlderHistoryPages,
  seedRealisticOlderTimeline,
  sendLiveTurnBeforeHydration,
  expectTimelineViewportAnchoredAfterPrepend,
  waitForTimelineGeometryToSettle,
  expectToolCallGroupPositionPreserved,
  rememberToolCallGroupPosition,
  seedItemPagedToolGroupTimeline,
  useChatDisplay,
  userNavigatesTimelineToHistoryStartWithKeyboard,
  userScrollsTimelineToHistoryStart,
} from "../support/helpers/timeline-pagination";

/** The first row that begins inside the viewport, i.e. what the reader sees at the top. */
async function readReadingRow(page: import("@playwright/test").Page) {
  const timeline = page.locator('[data-testid="agent-chat-scroll"]:visible').first();
  return timeline.evaluate((element) => {
    if (!(element instanceof HTMLElement)) return null;
    const viewportTop = element.getBoundingClientRect().top;
    const rows = element.querySelectorAll<HTMLElement>("[data-history-row-id]");
    for (const row of rows) {
      const bounds = row.getBoundingClientRect();
      const top = bounds.top - viewportTop;
      if (top >= 0) {
        return { id: row.dataset.historyRowId ?? "", top };
      }
    }
    return null;
  });
}

test.describe("Agent timeline pagination", () => {
  test("shows spoken words without voice instructions in history, live updates and after reload", async ({
    page,
  }, testInfo) => {
    const historyText = "Please check the voice history.";
    const liveText = "Now check the live voice message.";
    await withSpokenTimeline(historyText, async (agent) => {
      await openAgentTimeline(page, agent);
      await expectSpokenTimelinePrompt(page, historyText);
      await sendSpokenTimelinePrompt(agent, liveText);
      await expectSpokenTimelinePrompt(page, liveText);
      await captureSpokenTimeline(page, testInfo, "desktop");
      await reloadSpokenTimeline(page);
      await expectSpokenTimelinePrompt(page, liveText);
      await captureSpokenTimeline(page, testInfo, "compact");
      await expectSpokenTimelinePrompt(page, liveText);
    });
  });

  test("keeps the history-start gutter and visible position stable through the final page", async ({
    page,
  }) => {
    const agent = await seedLongMockAgentTimeline({ turns: 40 });
    try {
      const history = await holdOlderHistoryPages(page, agent);
      await openAgentTimeline(page, agent);
      await expectStableHistoryStartGutter(page);

      await userScrollsTimelineToHistoryStart(page);
      await history.expectRequestedPages(1);
      await expectStableHistoryStartGutter(page);
      const viewport = await rememberTimelineViewport(page);

      history.releasePage(1);
      await expectTimelineViewportAnchoredAfterPrepend(page, viewport);
      await history.expectSettledWithRequestedPages(1);
      await expectStableHistoryStartGutter(page);
    } finally {
      await agent.cleanup();
    }
  });

  test("loads one page each time the user returns to history start", async ({ page }) => {
    test.setTimeout(120_000);
    const agent = await seedLongMockAgentTimeline({ turns: 120 });
    try {
      const history = await holdOlderHistoryPages(page, agent);
      await openAgentTimeline(page, agent);
      await expectTimelinePromptVisible(page, agent.newestPrompt);
      await expectTimelinePromptCentered(page, agent.newestPrompt);
      await expectTimelinePromptNotMounted(page, agent.oldestPrompt);
      await expectTimelinePromptNotMounted(page, agent.initialTailOldestPrompt);

      await userScrollsTimelineToHistoryStart(page);
      await expectTimelinePromptVisible(page, agent.initialTailOldestPrompt);
      await history.expectRequestedPages(1);
      const viewport = await rememberTimelineViewport(page);
      history.releasePage(1);
      await expectTimelineViewportAnchoredAfterPrepend(page, viewport);
      await history.expectSettledWithRequestedPages(1);

      await userScrollsTimelineToHistoryStart(page);
      await expectTimelinePromptCentered(page, agent.firstOlderPagePrompt);
      await history.expectRequestedPages(2);
    } finally {
      await agent.cleanup();
    }
  });

  // Hosts paged by items can end a page inside a tool run. The older page extends the group
  // the reader is on, which changes the row hosting it; the reader must stay with that group
  // rather than land at history start and drain every older page.
  test("keeps the reading position when an older item page extends the tool-call group being read", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await useChatDisplay(page, "collapseToolCalls");
    const agent = await seedItemPagedToolGroupTimeline();
    try {
      const history = await holdOlderHistoryPages(page, agent, { itemPagedHost: true });
      await openAgentTimeline(page, agent);
      await expectTimelinePromptVisible(page, agent.newestPrompt);

      await userScrollsTimelineToHistoryStart(page);
      await history.expectRequestedPages(1);
      const reading = await rememberToolCallGroupPosition(page, agent.loadedCommands);

      history.releasePage(1);
      await expectToolCallGroupPositionPreserved(page, agent.totalCommands, reading);
      await history.expectSettledWithRequestedPages(1);
    } finally {
      await agent.cleanup();
    }
  });

  test("loads older history when the user navigates to history start with the keyboard", async ({
    page,
  }) => {
    const agent = await seedLongMockAgentTimeline({ turns: 40 });
    try {
      const history = await holdOlderHistoryPages(page, agent);
      await openAgentTimeline(page, agent);

      await userNavigatesTimelineToHistoryStartWithKeyboard(page);
      await history.expectRequestedPages(1);
    } finally {
      await agent.cleanup();
    }
  });

  test("does not repeat an assistant block that spans older history pages", async ({ page }) => {
    test.setTimeout(120_000);
    const agent = await seedRealisticOlderTimeline();
    try {
      const history = await holdOlderHistoryPages(page, agent);
      await openAgentTimeline(page, agent);
      await expectTimelinePromptVisible(page, agent.newestPrompt);

      await scrollThroughOlderHistoryPages(page, 3, history);
      history.expectNoRepeatedEntries();
    } finally {
      await agent.cleanup();
    }
  });

  test("keeps visible history anchored when live output grows during a prepend", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const agent = await seedLongMockAgentTimeline({ turns: 80 });
    try {
      const history = await holdOlderHistoryPages(page, agent);
      await openAgentTimeline(page, agent);
      await userScrollsTimelineToHistoryStart(page);
      await history.expectRequestedPages(1);
      const position = await rememberTimelinePromptPosition(page, agent.initialTailOldestPrompt);

      await agent.client.sendAgentMessage(
        agent.agentId,
        "timeline live during held older page: emit 20 coalesced agent stream updates",
      );
      await agent.client.waitForFinish(agent.agentId, 15_000);
      history.releasePage(1);

      await expectTimelinePromptPositionPreserved(page, position);
    } finally {
      await agent.cleanup();
    }
  });

  test("finishes loading an older page while live output continues", async ({ page }) => {
    test.setTimeout(120_000);
    // The live turn streams for thirty minutes, so it is still running at every assertion.
    const agent = await seedLongMockAgentTimeline({ turns: 40, liveTurns: "thirty-minute-stream" });
    try {
      const history = await holdOlderHistoryPages(page, agent);
      await openAgentTimeline(page, agent);
      await userScrollsTimelineToHistoryStart(page);
      await history.expectRequestedPages(1);

      await agent.client.sendAgentMessage(agent.agentId, "keep streaming while history settles");
      await agent.client.waitForAgentUpsert(
        agent.agentId,
        (snapshot) => snapshot.status === "running",
      );
      const timeline = page.locator('[data-testid="agent-chat-scroll"]:visible').first();
      await expect(timeline.getByText("walking through").first()).toBeAttached();
      history.releasePage(1);

      await expect(timeline.getByText(agent.newestOlderPagePrompt, { exact: true })).toBeAttached();
      await expect(page.getByTestId("load-older-history-spinner")).toBeHidden({ timeout: 5_000 });
      const running = await agent.client.fetchAgents({ scope: "active" });
      expect(running.entries.find((entry) => entry.agent.id === agent.agentId)?.agent.status).toBe(
        "running",
      );
    } finally {
      await agent.cleanup();
    }
  });

  test("loads one bounded batch per gesture when history start remains exposed", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const agent = await seedLongMockAgentTimeline({ turns: 120 });
    try {
      await makeLoadedTimelineFitViewport(page);
      const history = await holdOlderHistoryPages(page, agent);
      await openAgentTimeline(page, agent);
      await scrollTimelineToOldestLoadedEdge(page);
      await history.expectRequestedPages(1);
      await expect(page.getByTestId("load-older-history-spinner")).toBeVisible();

      history.releasePage(1);
      await expect(page.getByTestId("load-older-history-spinner")).toBeHidden();
      await expectTimelineAtHistoryStart(page);
      await history.expectSettledWithRequestedPages(1);

      await userScrollsTimelineToHistoryStart(page);
      await history.expectRequestedPages(2);
      await expect(page.getByTestId("load-older-history-spinner")).toBeVisible();

      history.releasePage(2);
      await expect(page.getByTestId("load-older-history-spinner")).toBeHidden();
      await history.expectSettledWithRequestedPages(2);
    } finally {
      await agent.cleanup();
    }
  });

  test("keeps complete loaded history reachable after reload", async ({ page }) => {
    test.setTimeout(120_000);
    const agent = await seedLongMockAgentTimeline({ turns: 80 });
    try {
      await openAgentTimeline(page, agent);
      await scrollTimelineUntilOlderHistoryIsReachable(page, agent.oldestPrompt);
      await expectTimelinePromptVisible(page, agent.oldestPrompt);

      const hydration = await holdDaemonHydration(page);
      await reloadAgentTimelineFromPersistedReplica(page, agent);
      hydration.release();
      await scrollTimelineUntilOlderHistoryIsReachable(page, agent.oldestPrompt);

      await expectTimelinePromptVisible(page, agent.oldestPrompt);
    } finally {
      await agent.cleanup();
    }
  });

  test("keeps the reading row in place when a restored timeline loads older history", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const agent = await seedLongMockAgentTimeline({ turns: 40 });
    try {
      await test.step("load a long timeline", async () => {
        await openAgentTimeline(page, agent);
        await scrollTimelineUntilOlderHistoryIsReachable(page, agent.oldestPrompt);
      });
      // Hold older pages before the reload so the restored connection is gated too.
      const history = await holdOlderHistoryPages(page, agent);
      // The restored replica keeps a bounded tail of complete turns.
      await test.step("restore from the replica cache", async () => {
        await reloadAgentTimelineFromPersistedReplica(page, agent);
      });

      await test.step("reach the restored history start", async () => {
        await userScrollsTimelineToHistoryStart(page);
        await history.expectRequestedPages(1);
      });
      const readingRow = await readReadingRow(page);
      const viewport = await rememberTimelineViewport(page);
      expect(readingRow).not.toBeNull();

      history.releasePage(1);
      await expectTimelineViewportAnchoredAfterPrepend(page, viewport);
      await waitForTimelineGeometryToSettle(page);

      const after = await readReadingRow(page);
      expect(after?.id).toBe(readingRow?.id);
      expect(Math.abs((after?.top ?? 0) - (readingRow?.top ?? 0))).toBeLessThanOrEqual(2);
    } finally {
      await agent.cleanup();
    }
  });

  test("preserves a live row received before replica hydration", async ({ page }) => {
    test.setTimeout(120_000);
    const agent = await seedLongMockAgentTimeline({ turns: 80 });
    try {
      await openAgentTimeline(page, agent);
      await scrollTimelineUntilOlderHistoryIsReachable(page, agent.oldestPrompt);

      const hydration = await holdBootstrapTimelinePage(page, agent);
      await reloadAgentTimelineFromPersistedReplica(page, agent);
      await hydration.waitForDelayedResponse();
      const livePrompt = await sendLiveTurnBeforeHydration(agent);
      await expectTimelinePromptVisible(page, livePrompt);

      hydration.release();
      await hydration.waitForDelayedCatchUp();
      await expectTimelinePromptVisible(page, livePrompt);
      hydration.releaseCatchUp();
      await scrollTimelineUntilOlderHistoryIsReachable(page, agent.oldestPrompt);
      await expectTimelinePromptVisible(page, agent.oldestPrompt);
      await scrollTimelineToNewestLoadedEdge(page);
      await expectTimelinePromptVisible(page, livePrompt);
    } finally {
      await agent.cleanup();
    }
  });

  test("loads compact older tool details on demand and reuses the resolved detail", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await useChatDisplay(page, "full");
    const agent = await seedCompactToolHistoryTimeline({ turns: 120, bytes: 16 * 1024 });
    try {
      const history = await holdOlderHistoryPages(page, agent);
      await openAgentTimeline(page, agent);
      await expectTimelinePromptVisible(page, agent.newestPrompt);

      await userScrollsTimelineToHistoryStart(page);
      await history.expectRequestedPages(1);
      history.releasePage(1);
      await history.expectSettledWithRequestedPages(1);

      const detailModes = history.beforeToolDetailModes();
      expect(detailModes.length).toBeGreaterThan(0);
      expect(detailModes.every((mode) => mode === "summary")).toBe(true);
      const toolCounts = history.beforeToolCallCounts();
      expect(toolCounts.compact).toBeGreaterThan(0);
      expect(toolCounts.full).toBe(0);
      const pageBytes = history.beforeResponseBytes();
      const originalToolOutputBytes = 80 * 16 * 1024;
      expect(pageBytes).toBeGreaterThan(0);
      expect(pageBytes).toBeLessThan(originalToolOutputBytes / 4);
      expect(history.itemDetailRequestCount()).toBe(0);

      await scrollTimelinePromptIntoView(page, agent.newestOlderPagePrompt);
      const timeline = page.locator('[data-testid="agent-chat-scroll"]:visible').first();
      const promptRow = timeline
        .locator("[data-history-row-id]")
        .filter({ hasText: agent.newestOlderPagePrompt })
        .first();
      await expect(promptRow).toBeVisible();
      const toolCallBadge = promptRow.locator(
        "xpath=following::*[@data-testid='tool-call-badge'][1]",
      );
      await expect(toolCallBadge).toBeVisible();
      await expect(toolCallBadge).toContainText("large-file.txt");
      await expect(timeline).not.toContainText("file xxxxxxxxxx");

      await toolCallBadge.click();
      await expect(timeline).toContainText("file xxxxxxxxxx");
      expect(history.itemDetailRequestCount()).toBe(1);

      await toolCallBadge.click();
      await toolCallBadge.click();
      await expect(timeline).toContainText("file xxxxxxxxxx");
      expect(history.itemDetailRequestCount()).toBe(1);
    } finally {
      await agent.cleanup();
    }
  });
});
