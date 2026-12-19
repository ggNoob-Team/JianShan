import type { AgentMessage } from "@getpaseo/protocol/agent-message";
import type { AgentTimelineItem, ToolCallDetail } from "@getpaseo/protocol/agent-types";

const DEFAULT_MAX_ENTRIES = 32;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

export interface ToolCallDetailResolution {
  detail: ToolCallDetail;
  error: unknown;
  metadata?: Record<string, unknown>;
  agentMessage?: AgentMessage;
}

export interface ToolCallDetailRequest {
  cursor: { epoch: string; seq: number };
  callId: string;
  name: string;
}

export interface TimelineItemDetailPayloadLike {
  entry: { item: AgentTimelineItem } | null;
  staleCursor: boolean;
  error: string | null;
}

export interface ToolCallDetailLoaderInput {
  serverId: string;
  agentId: string;
  cursor: { epoch: string; seq: number };
  callId: string;
  name: string;
  fetchDetail: (
    agentId: string,
    cursor: { epoch: string; seq: number },
  ) => Promise<TimelineItemDetailPayloadLike>;
  cache?: AgentTimelineItemDetailCache;
}

interface CacheEntry {
  value: ToolCallDetailResolution;
  bytes: number;
}

function estimateBytes(value: unknown): number {
  try {
    // UTF-16 code units * 2 is a safe upper estimate for UTF-8 in the common range.
    return JSON.stringify(value).length * 2;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function toolCallDetailCacheKey(input: {
  serverId: string;
  agentId: string;
  cursor: { epoch: string; seq: number };
  callId: string;
  name: string;
}): string {
  return JSON.stringify([
    input.serverId,
    input.agentId,
    input.cursor.epoch,
    input.cursor.seq,
    input.callId,
    input.name,
  ]);
}

export class AgentTimelineItemDetailCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<ToolCallDetailResolution>>();
  private totalBytes = 0;

  constructor(
    private readonly limits: { maxEntries: number; maxBytes: number } = {
      maxEntries: DEFAULT_MAX_ENTRIES,
      maxBytes: DEFAULT_MAX_BYTES,
    },
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  get(key: string): ToolCallDetailResolution | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  load(
    key: string,
    loader: () => Promise<ToolCallDetailResolution>,
  ): Promise<ToolCallDetailResolution> {
    const cached = this.get(key);
    if (cached) return Promise.resolve(cached);
    const existing = this.inFlight.get(key);
    if (existing) return existing;

    const request = loader()
      .then((value) => {
        this.set(key, value);
        return value;
      })
      .finally(() => {
        if (this.inFlight.get(key) === request) {
          this.inFlight.delete(key);
        }
      });
    this.inFlight.set(key, request);
    return request;
  }

  clear(): void {
    this.entries.clear();
    this.inFlight.clear();
    this.totalBytes = 0;
  }

  private set(key: string, value: ToolCallDetailResolution): void {
    const bytes = estimateBytes(value);
    if (this.limits.maxEntries <= 0 || bytes > this.limits.maxBytes) return;

    const previous = this.entries.get(key);
    if (previous) {
      this.entries.delete(key);
      this.totalBytes -= previous.bytes;
    }
    this.entries.set(key, { value, bytes });
    this.totalBytes += bytes;

    while (this.entries.size > this.limits.maxEntries || this.totalBytes > this.limits.maxBytes) {
      const oldestKey = this.entries.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) this.totalBytes -= oldest.bytes;
    }
  }
}

export const defaultAgentTimelineItemDetailCache = new AgentTimelineItemDetailCache();

export async function loadToolCallDetail(
  input: ToolCallDetailLoaderInput,
): Promise<ToolCallDetailResolution> {
  const cache = input.cache ?? defaultAgentTimelineItemDetailCache;
  const key = toolCallDetailCacheKey(input);
  return cache.load(key, async () => {
    const payload = await input.fetchDetail(input.agentId, input.cursor);
    if (payload.error) {
      throw new Error(payload.error);
    }
    if (payload.staleCursor) {
      throw new Error("Timeline item changed; reload history and try again.");
    }
    const item = payload.entry?.item;
    if (!item || item.type !== "tool_call") {
      throw new Error("Timeline item detail is unavailable.");
    }
    if (item.callId !== input.callId || item.name !== input.name) {
      throw new Error("Timeline item detail no longer matches this tool call.");
    }
    return {
      detail: item.detail,
      error: item.error,
      ...(item.metadata ? { metadata: item.metadata } : {}),
      ...(item.agentMessage ? { agentMessage: item.agentMessage } : {}),
    };
  });
}
