import { describe, expect, test } from "vitest";
import type { SessionConfigOption, Usage } from "@agentclientprotocol/sdk";

import {
  deriveControlsFromACP,
  deriveModelDefinitionsFromACP,
  deriveSelectorOptions,
  mapACPUsage,
  summarizeACPRequestError,
} from "./acp-agent.js";

describe("ACP config option behavior", () => {
  test("flattens grouped selector choices while retaining group metadata and the current default", () => {
    const configOptions = [
      {
        id: "thought-level",
        name: "Thinking level",
        category: "thought_level",
        type: "select",
        currentValue: "balanced",
        options: [
          {
            group: "Standard",
            name: "Standard",
            options: [
              { value: "fast", name: "Fast", description: "Short reasoning" },
              { value: "balanced", name: "Balanced", description: "Normal reasoning" },
            ],
          },
          {
            group: "Advanced",
            name: "Advanced",
            options: [{ value: "deep", name: "Deep", description: "Long reasoning" }],
          },
        ],
      },
    ] satisfies SessionConfigOption[];

    expect(deriveSelectorOptions(configOptions, "thought_level")).toEqual([
      {
        id: "fast",
        label: "Fast",
        description: "Short reasoning",
        isDefault: false,
        metadata: { group: "Standard" },
      },
      {
        id: "balanced",
        label: "Balanced",
        description: "Normal reasoning",
        isDefault: true,
        metadata: { group: "Standard" },
      },
      {
        id: "deep",
        label: "Deep",
        description: "Long reasoning",
        isDefault: false,
        metadata: { group: "Advanced" },
      },
    ]);
  });

  test("exposes configured ACP feature choices without inventing missing options", () => {
    const configOptions = [
      {
        id: "approval-policy",
        name: "Approval policy",
        category: "advanced",
        type: "select",
        currentValue: "ask",
        options: [
          { value: "ask", name: "Ask", description: "Ask before execution" },
          { value: "never", name: "Never", description: "Never ask" },
        ],
      },
    ] satisfies SessionConfigOption[];

    expect(
      deriveControlsFromACP(configOptions, [
        {
          id: "approval",
          label: "Approval",
          configId: "approval-policy",
          category: "advanced",
          icon: "shield",
        },
        {
          id: "missing",
          label: "Missing",
          configId: "does-not-exist",
        },
      ]),
    ).toEqual([
      {
        type: "select",
        key: "approval",
        label: "Approval",
        description: undefined,
        tooltip: undefined,
        icon: "shield",
        choices: [
          { value: "ask", label: "Ask", description: "Ask before execution" },
          { value: "never", label: "Never", description: "Never ask" },
        ],
      },
    ]);
  });

  test("maps the advertised ACP model catalog and thought-level defaults", () => {
    const configOptions = [
      {
        id: "thought-level",
        name: "Thinking level",
        category: "thought_level",
        type: "select",
        currentValue: "high",
        options: [
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
        ],
      },
    ] satisfies SessionConfigOption[];

    expect(
      deriveModelDefinitionsFromACP(
        "copilot",
        {
          availableModels: [
            { modelId: "gpt-5", name: "GPT-5", description: "General purpose" },
            { modelId: "sonnet", name: "Sonnet", description: null },
          ],
          currentModelId: "sonnet",
        },
        configOptions,
      ),
    ).toEqual([
      {
        provider: "copilot",
        id: "gpt-5",
        label: "GPT-5",
        description: "General purpose",
        isDefault: false,
        thinkingOptions: [
          {
            id: "medium",
            label: "Medium",
            description: undefined,
            isDefault: false,
            metadata: undefined,
          },
          {
            id: "high",
            label: "High",
            description: undefined,
            isDefault: true,
            metadata: undefined,
          },
        ],
        defaultThinkingOptionId: "high",
      },
      {
        provider: "copilot",
        id: "sonnet",
        label: "Sonnet",
        description: undefined,
        isDefault: true,
        thinkingOptions: [
          {
            id: "medium",
            label: "Medium",
            description: undefined,
            isDefault: false,
            metadata: undefined,
          },
          {
            id: "high",
            label: "High",
            description: undefined,
            isDefault: true,
            metadata: undefined,
          },
        ],
        defaultThinkingOptionId: "high",
      },
    ]);
  });
});

test("ACP usage and request errors retain provider diagnostics", () => {
  const usage = {
    inputTokens: 12,
    outputTokens: 7,
    cachedReadTokens: 5,
    totalTokens: 24,
  } satisfies Usage;

  expect(mapACPUsage(usage)).toEqual({
    inputTokens: 12,
    outputTokens: 7,
    cachedInputTokens: 5,
  });
  expect(mapACPUsage(undefined)).toEqual(undefined);

  expect(summarizeACPRequestError(new Error("transport closed"))).toEqual({
    message: "transport closed",
  });
  expect(summarizeACPRequestError({ reason: "bad request" })).toEqual({
    message: "[object Object]",
  });
});
