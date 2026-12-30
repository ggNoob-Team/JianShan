import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { expectAgentIdle, expectAgentReadyToInterrupt } from "../support/helpers/agent-stream";
import {
  drillIntoProvider,
  expectComposerMode,
  expectComposerModel,
  openModelPicker,
  selectModelRow,
} from "../support/helpers/agent-profiles";
import { expectWorkspaceAgentConfiguration } from "../support/helpers/command-center-agent-controls";
import {
  expectComposerVisible,
  submitMessage,
  submitMessageWithButton,
} from "../support/helpers/composer";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { approveClientPluginsInUi } from "../support/helpers/plugin-execution-approval";
import { copyPluginExample } from "../support/helpers/plugin-fixture";
import { userScrollsTimelineToHistoryStart } from "../support/helpers/timeline-pagination";

const DIRECT_PROVIDER = {
  id: "direct-example",
  label: "Direct provider example",
  pluginId: "provider-direct-example",
  modelId: "example-1",
  modelLabel: "Example 1",
  modeLabel: "Build",
} as const;

// Disable external CLIs so the E2E host deterministically exposes only Mock +
// the installed Direct provider plugin on both developer machines and CI.
test.use({
  e2eDaemonConfig: {
    version: 1,
    agents: {
      providers: {
        claude: { enabled: false },
        codex: { enabled: false },
        copilot: { enabled: false },
        opencode: { enabled: false },
        pi: { enabled: false },
        omp: { enabled: false },
        antigravity: { enabled: false },
        hoplite: { enabled: false },
      },
    },
  },
});

interface PluginInstallDaemonClient {
  connect(): Promise<void>;
  close(): Promise<void>;
  getDaemonConfig(): Promise<{ config: { pluginsEnabled?: boolean } }>;
  patchDaemonConfig(config: { pluginsEnabled?: boolean }): Promise<unknown>;
  installDirectoryPlugin(directory: string): Promise<unknown>;
  removePlugin(pluginId: string): Promise<void>;
  getProvidersSnapshot(): Promise<{
    entries: Array<{ provider: string; available?: boolean }>;
  }>;
}

async function hasDirectProvider(client: PluginInstallDaemonClient): Promise<boolean> {
  const snapshot = await client.getProvidersSnapshot();
  return snapshot.entries.some((entry) => entry.provider === DIRECT_PROVIDER.id);
}

async function expectSwitchMarkerCountAfterScroll(page: Page, expected: number): Promise<void> {
  await expect
    .poll(
      async () => {
        await userScrollsTimelineToHistoryStart(page);
        return await page.getByTestId("provider-switch-marker").count();
      },
      { timeout: 30_000 },
    )
    .toBe(expected);
}

async function captureQaScreenshot(page: Page, fileName: string): Promise<void> {
  const dir = process.env.PASEO_QA_SCREENSHOT_DIR?.trim();
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, fileName), fullPage: false });
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return Math.ceil(doc.scrollWidth - doc.clientWidth);
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

async function startSwitchOrderGuard(page: Page): Promise<void> {
  await page.evaluate(() => {
    const violations: string[] = [];
    let stopped = false;
    const step = () => {
      const msgs = Array.from(document.querySelectorAll('[data-testid="user-message"]'));
      const markers = Array.from(
        document.querySelectorAll('[data-testid="provider-switch-marker"]'),
      );
      const banner = document.querySelector('[data-testid="staged-provider-switch-banner"]');
      if (msgs.length >= 2) {
        const secondMsg = msgs[msgs.length - 1];
        const lastMarker = markers[markers.length - 1];
        if (!lastMarker) {
          violations.push("user-message painted without switch marker");
        } else {
          const msgRect = secondMsg.getBoundingClientRect();
          const markerRect = lastMarker.getBoundingClientRect();
          if (markerRect.top > msgRect.top) {
            violations.push(
              `switch marker painted below user-message (${Math.round(markerRect.top)} > ${Math.round(msgRect.top)})`,
            );
          }
        }
        if (banner && banner.getBoundingClientRect().height > 0) {
          violations.push("staged-provider-switch-banner stayed visible after submit");
        }
      }
      if (!stopped) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    (window as unknown as { __stopSwitchOrderGuard?: () => string[] }).__stopSwitchOrderGuard =
      () => {
        stopped = true;
        return violations;
      };
  });
}

async function stopSwitchOrderGuard(page: Page): Promise<string[]> {
  return await page.evaluate(
    () =>
      (
        window as unknown as { __stopSwitchOrderGuard?: () => string[] }
      ).__stopSwitchOrderGuard?.() ?? [],
  );
}

async function completeMockTurn(
  page: Page,
  agent: Awaited<ReturnType<typeof seedMockAgentWorkspace>>,
  prompt: string,
): Promise<Locator> {
  await submitMessage(page, prompt);
  const userMessage = page.getByTestId("user-message").filter({ hasText: prompt });
  await expect(userMessage).toBeVisible({ timeout: 30_000 });
  const finish = await agent.client.waitForFinish(agent.agentId, 30_000);
  expect(finish.status).toBe("idle");
  await expectAgentIdle(page);
  await expect(userMessage).toHaveAttribute("aria-busy", "false");
  return userMessage;
}

async function completeDirectTurn(
  page: Page,
  agent: Awaited<ReturnType<typeof seedMockAgentWorkspace>>,
  prompt: string,
  options?: { useSendButton?: boolean },
): Promise<Locator> {
  if (options?.useSendButton) {
    await submitMessageWithButton(page, prompt);
  } else {
    await submitMessage(page, prompt);
  }
  const userMessage = page.getByTestId("user-message").filter({ hasText: prompt });
  await expect(userMessage).toBeVisible({ timeout: 30_000 });
  const finish = await agent.client.waitForFinish(agent.agentId, 30_000);
  expect(finish.status).toBe("idle");
  await expectAgentIdle(page);
  await expect(userMessage).toHaveAttribute("aria-busy", "false");
  return userMessage;
}

async function stageProviderDesktop(
  page: Page,
  providerId: string,
  modelId: string,
): Promise<void> {
  await openModelPicker(page);
  const picker = page.getByTestId("combobox-desktop-container");
  const backButton = picker.getByTestId("sheet-header-back");
  await expect(backButton).toBeVisible();
  await expect(picker.getByTestId("model-picker-rail")).toHaveCount(0);
  await backButton.click();
  await expect(picker.getByTestId("model-picker-rail")).toBeVisible();
  await drillIntoProvider(page, providerId);
  await selectModelRow(page, { provider: providerId, modelId });
  await expect(page.getByTestId("staged-provider-switch-banner")).toHaveCount(0);
}

async function rememberDirectProviderOptions(page: Page): Promise<void> {
  await page.addInitScript((provider) => {
    localStorage.setItem(
      "@paseo:create-agent-preferences",
      JSON.stringify({
        providerPreferences: {
          [provider]: { options: { sandbox_mode: null, retired: true, voice: "direct" } },
        },
      }),
    );
  }, DIRECT_PROVIDER.id);
}

async function stageDirectProviderDesktop(page: Page): Promise<void> {
  await stageProviderDesktop(page, DIRECT_PROVIDER.id, DIRECT_PROVIDER.modelId);
}

async function stageDirectProviderCompact(page: Page): Promise<void> {
  await page.getByTestId("combined-model-selector").filter({ visible: true }).first().click();
  await expect(page.getByTestId("agent-controls-model")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("agent-controls-model").click();
  const modelPage = page.getByTestId("mobile-model-page");
  await expect(modelPage).toBeVisible({ timeout: 30_000 });
  const collapsedProvider = modelPage.getByTestId(`model-provider-${DIRECT_PROVIDER.id}`);
  if (await collapsedProvider.isVisible()) {
    await collapsedProvider.click();
  }
  await modelPage.getByTestId(`model-row-${DIRECT_PROVIDER.id}-${DIRECT_PROVIDER.modelId}`).click();
  await expect(page.getByTestId("agent-controls-settings-list")).toBeVisible({ timeout: 30_000 });
  // Dismiss the agent-controls sheet so the composer is ready to submit.
  await page.getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(page.getByTestId("agent-controls-model")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("staged-provider-switch-banner")).toHaveCount(0);
}

async function rewindConversation(page: Page, userMessage: Locator, prompt: string): Promise<void> {
  await userMessage.getByText(prompt, { exact: true }).hover();
  await userMessage.getByRole("button", { name: "Rewind to this message", exact: true }).click();
  await page.getByRole("menuitem", { name: "Rewind conversation", exact: true }).click();
}

test.describe.serial("Provider switching in chat", () => {
  let pluginClient: PluginInstallDaemonClient;
  let pluginFixture: Awaited<ReturnType<typeof copyPluginExample>>;
  let previousPluginsEnabled: boolean | undefined;

  test.beforeAll(async () => {
    pluginClient = await connectDaemonClient<PluginInstallDaemonClient>({
      clientIdPrefix: "provider-switching-e2e",
    });
    pluginFixture = await copyPluginExample("provider-direct");
    previousPluginsEnabled = (await pluginClient.getDaemonConfig()).config.pluginsEnabled;
    await pluginClient.patchDaemonConfig({ pluginsEnabled: true });
    await pluginClient.installDirectoryPlugin(pluginFixture.directory);
    await expect.poll(() => hasDirectProvider(pluginClient), { timeout: 30_000 }).toBe(true);
  });

  test.afterAll(async () => {
    await pluginClient?.removePlugin(DIRECT_PROVIDER.pluginId).catch(() => undefined);
    await pluginClient
      ?.patchDaemonConfig({ pluginsEnabled: previousPluginsEnabled })
      .catch(() => undefined);
    await pluginClient?.close().catch(() => undefined);
    await pluginFixture?.cleanup().catch(() => undefined);
  });

  test("stages, cancels, switches providers, checks static marker, scopes rewind, and survives reload", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1280, height: 800 });

    const preSwitchPrompt = "First prompt on Mock before switching.";
    const postSwitchPrompt = "Follow up on Direct provider after switching.";
    const postRewindPrompt = "Continue on Direct provider after rewinding.";

    const workspace = await seedMockAgentWorkspace({
      clientName: "Provider switch test",
      repoPrefix: "provider-switch-desktop-",
      title: "Provider switch desktop",
      model: "ten-second-stream",
      modeId: "load-test",
    });

    try {
      await rememberDirectProviderOptions(page);
      await openAgentRoute(page, workspace);
      await approveClientPluginsInUi(page, [DIRECT_PROVIDER.pluginId]);
      await expectComposerVisible(page);
      await expectComposerMode(page, "Load test");

      const initialUrl = page.url();
      await completeMockTurn(page, workspace, preSwitchPrompt);

      await test.step("staging updates only draft state and reselecting the original model cancels", async () => {
        await stageDirectProviderDesktop(page);
        await expectComposerModel(page, DIRECT_PROVIDER.modelLabel);
        await expectComposerMode(page, DIRECT_PROVIDER.modeLabel);
        await expect(page.getByTestId("provider-switch-marker")).toHaveCount(0);
        await expectWorkspaceAgentConfiguration(workspace, {
          id: workspace.agentId,
          provider: "mock",
          model: "ten-second-stream",
          modeId: "load-test",
        });
        // Editing a staged provider option must keep all staged option controls visible.
        const conciseToggle = page.getByRole("button", { name: /Concise responses/i }).first();
        const voiceSelect = page.getByRole("button", { name: /Voice/i }).first();
        await expect(conciseToggle).toBeVisible();
        await expect(voiceSelect).toBeVisible();
        await conciseToggle.click();
        await expect(conciseToggle).toBeVisible();
        await expect(voiceSelect).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await captureQaScreenshot(page, "desktop-staged-switch.png");

        await stageProviderDesktop(page, "mock", "ten-second-stream");
        await expect(page.getByTestId("staged-provider-switch-banner")).toHaveCount(0);
        await expectComposerMode(page, "Load test");

        // Choosing a different model on the original provider is still only a draft.
        await stageDirectProviderDesktop(page);
        await openModelPicker(page);
        const picker = page.getByTestId("combobox-desktop-container");
        const backButton = picker.getByTestId("sheet-header-back");
        await backButton.click();
        await drillIntoProvider(page, "mock");
        await selectModelRow(page, { provider: "mock", modelId: "one-minute-stream" });
        await expect(page.getByTestId("staged-provider-switch-banner")).toHaveCount(0);
        await expectComposerModel(page, "One minute stream");
        await expectWorkspaceAgentConfiguration(workspace, {
          id: workspace.agentId,
          provider: "mock",
          model: "ten-second-stream",
          modeId: "load-test",
        });
      });

      await test.step("submitting commits the switch in place with clean user display text and static marker", async () => {
        await stageDirectProviderDesktop(page);
        await startSwitchOrderGuard(page);
        const switchedMessage = await completeDirectTurn(page, workspace, postSwitchPrompt);
        expect(await stopSwitchOrderGuard(page)).toEqual([]);

        expect(page.url()).toBe(initialUrl);
        await expect(page.getByTestId("staged-provider-switch-banner")).toHaveCount(0);
        await expectWorkspaceAgentConfiguration(workspace, {
          id: workspace.agentId,
          provider: DIRECT_PROVIDER.id,
          model: DIRECT_PROVIDER.modelId,
          modeId: "build",
        });

        // Clean display text: handoff summary must never leak into the visible user bubble.
        await expect(switchedMessage).toContainText(postSwitchPrompt);
        await expect(switchedMessage).not.toContainText("<chat-history-summary>");

        // Direct provider echoes its prompt, proving bounded pre-switch context was attached.
        const directReply = page
          .getByTestId("assistant-message")
          .filter({ hasText: "Echo:" })
          .last();
        await expect(directReply).toContainText(preSwitchPrompt);
        await expect(directReply).toContainText(postSwitchPrompt);

        const marker = page.getByTestId("provider-switch-marker");
        await expect(marker).toHaveText("Model switched from Ten second stream to Example 1");
        await expect(marker.getByRole("button")).toHaveCount(0);
        await marker.scrollIntoViewIfNeeded();
        await expectNoHorizontalOverflow(page);
        await captureQaScreenshot(page, "desktop-switched.png");
      });

      await test.step("switching back to Mock enforces segment-scoped rewind and preserves pre-switch turns", async () => {
        const backToMockPrompt = "Switch back to Mock for segment-scoped rewind.";
        await stageProviderDesktop(page, "mock", "ten-second-stream");
        await expectComposerModel(page, "Ten second stream");

        const backToMockMessage = await completeMockTurn(page, workspace, backToMockPrompt);
        await expect(backToMockMessage).not.toContainText("<chat-history-summary>");
        await expect(page.getByTestId("provider-switch-marker")).toHaveCount(2, {
          timeout: 30_000,
        });
        await expectWorkspaceAgentConfiguration(workspace, {
          id: workspace.agentId,
          provider: "mock",
          model: "ten-second-stream",
          modeId: "load-test",
        });

        // Pre-switch prompts from earlier segments must not expose rewind even though Mock supports it.
        const preSwitchMessage = page
          .getByTestId("user-message")
          .filter({ hasText: preSwitchPrompt });
        await preSwitchMessage.scrollIntoViewIfNeeded();
        await preSwitchMessage.getByText(preSwitchPrompt, { exact: true }).hover();
        await expect(
          preSwitchMessage.getByRole("button", { name: "Rewind to this message", exact: true }),
        ).toHaveCount(0);

        const directMessage = page
          .getByTestId("user-message")
          .filter({ hasText: postSwitchPrompt });
        await directMessage.scrollIntoViewIfNeeded();
        await directMessage.getByText(postSwitchPrompt, { exact: true }).hover();
        await expect(
          directMessage.getByRole("button", { name: "Rewind to this message", exact: true }),
        ).toHaveCount(0);

        // Post-switch prompt on Mock CAN rewind without retiring earlier segments or markers.
        await backToMockMessage.scrollIntoViewIfNeeded();
        await rewindConversation(page, backToMockMessage, backToMockPrompt);
        await expect(
          page.getByTestId("user-message").filter({ hasText: backToMockPrompt }),
        ).toHaveCount(0, { timeout: 30_000 });
        await expect(
          page.getByTestId("user-message").filter({ hasText: preSwitchPrompt }),
        ).toBeVisible();
        await expect(
          page.getByTestId("user-message").filter({ hasText: postSwitchPrompt }),
        ).toBeVisible();
        await expect(page.getByTestId("provider-switch-marker")).toHaveCount(2);

        // Continuing in the now-empty active segment completes cleanly.
        const retriedMessage = await completeMockTurn(page, workspace, postRewindPrompt);
        await expect(retriedMessage).not.toContainText("<chat-history-summary>");
      });

      await test.step("reload preserves the switched provider, markers, and rewind boundary", async () => {
        await page.reload();
        await expectComposerVisible(page);
        await expectComposerModel(page, "Ten second stream");
        await expectSwitchMarkerCountAfterScroll(page, 2);
        const reloadedDirect = page
          .getByTestId("user-message")
          .filter({ hasText: postSwitchPrompt });
        await expect(reloadedDirect).toBeVisible();
        await expect(
          page.getByTestId("user-message").filter({ hasText: postRewindPrompt }),
        ).toBeVisible();

        await reloadedDirect.scrollIntoViewIfNeeded();
        await reloadedDirect.getByText(postSwitchPrompt, { exact: true }).hover();
        await expect(
          reloadedDirect.getByRole("button", { name: "Rewind to this message", exact: true }),
        ).toHaveCount(0);
      });
    } finally {
      await workspace.cleanup();
    }
  });

  test("an older host still shows all providers and explains why an existing chat cannot switch", async ({
    page,
  }) => {
    const gate = await installDaemonWebSocketGate(page, { omitProviderSwitching: true });
    const workspace = await seedMockAgentWorkspace({
      clientName: "Provider switch test",
      repoPrefix: "provider-switch-legacy-",
      title: "Legacy host picker",
      model: "ten-second-stream",
      modeId: "load-test",
    });
    try {
      await openAgentRoute(page, workspace);
      await approveClientPluginsInUi(page, [DIRECT_PROVIDER.pluginId]);
      await expectComposerVisible(page);
      await stageDirectProviderDesktop(page);
      await expect(
        page.getByText("Update this host to switch providers in an existing chat.", {
          exact: true,
        }),
      ).toBeVisible();
      await expectComposerModel(page, "Ten second stream");
      expect(gate.getClientRequestCount("agent.provider.switch.request")).toBe(0);
      expect(gate.getClientRequestCount("set_agent_model_request")).toBe(0);
      await expectWorkspaceAgentConfiguration(workspace, {
        id: workspace.agentId,
        provider: "mock",
        model: "ten-second-stream",
        modeId: "load-test",
      });
    } finally {
      await workspace.cleanup();
    }
  });

  test("locks the model picker until stopped, then stages a same-provider switch", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const workspace = await seedMockAgentWorkspace({
      clientName: "Provider switch test",
      repoPrefix: "provider-switch-running-",
      title: "Stop before switching",
      model: "one-minute-stream",
      modeId: "load-test",
    });
    try {
      await openAgentRoute(page, workspace);
      await approveClientPluginsInUi(page, [DIRECT_PROVIDER.pluginId]);
      await expectComposerVisible(page);
      await submitMessage(page, "Run a long turn");
      await expectAgentReadyToInterrupt(page);
      const trigger = page.getByTestId("combined-model-selector").filter({ visible: true }).first();
      await expect(trigger).toBeDisabled();
      await page.getByRole("button", { name: "Stop agent", exact: true }).click();
      await expect(trigger).toBeEnabled();
      await stageProviderDesktop(page, "mock", "ten-second-stream");
      await expectComposerModel(page, "Ten second stream");
      await expectWorkspaceAgentConfiguration(workspace, {
        id: workspace.agentId,
        provider: "mock",
        model: "one-minute-stream",
        modeId: "load-test",
      });
      await expect(page.getByTestId("provider-switch-marker")).toHaveCount(0);
      await startSwitchOrderGuard(page);
      await completeMockTurn(page, workspace, "Continue in this chat");
      expect(await stopSwitchOrderGuard(page)).toEqual([]);
      await expect(page.getByTestId("provider-switch-marker")).toHaveText(
        "Model switched from One minute stream to Ten second stream",
      );
      await expectWorkspaceAgentConfiguration(workspace, {
        id: workspace.agentId,
        provider: "mock",
        model: "ten-second-stream",
        modeId: "load-test",
      });
    } finally {
      await workspace.cleanup();
    }
  });

  test("switches providers cleanly on a compact viewport with zero horizontal overflow", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 390, height: 844 });

    const preSwitchPrompt = "Compact turn on Mock.";
    const postSwitchPrompt = "Compact handoff on Direct.";

    const workspace = await seedMockAgentWorkspace({
      clientName: "Provider switch test",
      repoPrefix: "provider-switch-compact-",
      title: "Provider switch compact",
      model: "ten-second-stream",
      modeId: "load-test",
    });

    try {
      await openAgentRoute(page, workspace);
      await approveClientPluginsInUi(page, [DIRECT_PROVIDER.pluginId]);
      await expectComposerVisible(page);

      await submitMessageWithButton(page, preSwitchPrompt);
      await expect(
        page.getByTestId("user-message").filter({ hasText: preSwitchPrompt }),
      ).toBeVisible({ timeout: 30_000 });
      const firstFinish = await workspace.client.waitForFinish(workspace.agentId, 30_000);
      expect(firstFinish.status).toBe("idle");
      await expectAgentIdle(page);

      await stageDirectProviderCompact(page);
      await expectNoHorizontalOverflow(page);
      await captureQaScreenshot(page, "compact-staged-switch.png");

      const switchedMessage = await completeDirectTurn(page, workspace, postSwitchPrompt, {
        useSendButton: true,
      });
      await expect(switchedMessage).not.toContainText("<chat-history-summary>");

      const marker = page.getByTestId("provider-switch-marker");
      await expect(marker).toBeVisible({ timeout: 30_000 });
      await marker.scrollIntoViewIfNeeded();
      await expect(marker).toHaveText("Model switched from Ten second stream to Example 1");
      await expect(marker.getByRole("button")).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
      await captureQaScreenshot(page, "compact-switched.png");
    } finally {
      await workspace.cleanup();
    }
  });
});
