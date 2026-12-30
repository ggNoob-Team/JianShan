import { describe, expect, test } from "vitest";
import { createAgentMessageDelivery } from "./delivery.js";
import { createMemoryAgentMessageQueueStore } from "./internal/memory-store.js";

describe("AgentMessageDelivery upstream E70", () => {
  test("deduplicates an identical retry, rejects a conflicting retry, and clears the queue", async () => {
    const store = createMemoryAgentMessageQueueStore();
    const errors: unknown[] = [];
    const delivery = createAgentMessageDelivery({
      store,
      isRunning: () => true,
      dispatch: async (request) => {
        request.admit();
        return "turn_started";
      },
      onError: (error) => errors.push(error),
    });

    const first = await delivery.enqueue({
      recipientId: "agent-upstream",
      messageId: "retry-1",
      text: "retryable prompt",
      fingerprint: "fingerprint-a",
    });
    const duplicate = await delivery.enqueue({
      recipientId: "agent-upstream",
      messageId: "retry-1",
      text: "retryable prompt",
      fingerprint: "fingerprint-a",
    });

    expect(first.status).toBe("queued");
    expect(duplicate.status).toBe("queued");
    expect(duplicate.messageId).toBe(first.messageId);
    expect(await store.listByRecipient("agent-upstream")).toHaveLength(1);

    await expect(
      delivery.enqueue({
        recipientId: "agent-upstream",
        messageId: "retry-1",
        text: "changed prompt",
        fingerprint: "fingerprint-b",
      }),
    ).rejects.toThrow("agent_request_key_conflict");
    expect(errors).toEqual([]);
    expect(await store.listByRecipient("agent-upstream")).toHaveLength(1);

    await delivery.clearRecipient("agent-upstream", "archived");
    expect(await store.listByRecipient("agent-upstream")).toEqual([]);
    expect(delivery.pendingMessageIds("agent-upstream")).toEqual([]);
    await delivery.close();
  });
});
