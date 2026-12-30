import { describe, expect, it, vi } from "vitest";
import {
  GITHUB_CACHE_TTL_MS,
  getBlockingColdCache,
  type WebsiteCacheContext,
} from "~/github-cache";
import {
  getLatestAndroidVersion,
  getReleaseChannels,
  type ReleaseChannels,
} from "~/latest-release";

class MemoryCache implements KVNamespace {
  readonly values = new Map<string, string>();
  readonly writes: Array<{ key: string; value: string }> = [];

  seed(key: string, value: unknown): void {
    this.values.set(key, JSON.stringify(value));
  }

  async get(
    key: string,
    options?: Partial<KVNamespaceGetOptions<undefined>>,
  ): Promise<string | null>;
  async get(key: string, type: "text"): Promise<string | null>;
  async get<ExpectedValue = unknown>(key: string, type: "json"): Promise<ExpectedValue | null>;
  async get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null>;
  async get(key: string, type: "stream"): Promise<ReadableStream | null>;
  async get(key: string, options?: KVNamespaceGetOptions<"text">): Promise<string | null>;
  async get<ExpectedValue = unknown>(
    key: string,
    options?: KVNamespaceGetOptions<"json">,
  ): Promise<ExpectedValue | null>;
  async get(
    key: string,
    options?: KVNamespaceGetOptions<"arrayBuffer">,
  ): Promise<ArrayBuffer | null>;
  async get(key: string, options?: KVNamespaceGetOptions<"stream">): Promise<ReadableStream | null>;
  async get(key: string[], type: "text"): Promise<Map<string, string | null>>;
  async get<ExpectedValue = unknown>(
    key: string[],
    type: "json",
  ): Promise<Map<string, ExpectedValue | null>>;
  async get(
    key: string[],
    options?: Partial<KVNamespaceGetOptions<undefined>>,
  ): Promise<Map<string, string | null>>;
  async get(
    key: string[],
    options?: KVNamespaceGetOptions<"text">,
  ): Promise<Map<string, string | null>>;
  async get<ExpectedValue = unknown>(
    key: string[],
    options?: KVNamespaceGetOptions<"json">,
  ): Promise<Map<string, ExpectedValue | null>>;
  async get(key: string | string[], options?: unknown): Promise<unknown> {
    if (Array.isArray(key)) {
      return new Map(key.map((entry) => [entry, this.values.get(entry) ?? null]));
    }

    const value = this.values.get(key) ?? null;
    if (value === null) return null;
    if (
      options === "json" ||
      (typeof options === "object" &&
        options !== null &&
        "type" in options &&
        options.type === "json")
    ) {
      return JSON.parse(value);
    }
    if (
      options === "arrayBuffer" ||
      (typeof options === "object" &&
        options !== null &&
        "type" in options &&
        options.type === "arrayBuffer")
    ) {
      return null;
    }
    if (
      options === "stream" ||
      (typeof options === "object" &&
        options !== null &&
        "type" in options &&
        options.type === "stream")
    ) {
      return null;
    }
    return value;
  }

  async put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream,
    _options?: KVNamespacePutOptions,
  ): Promise<void> {
    if (typeof value !== "string") throw new Error("MemoryCache only accepts string values");
    this.values.set(key, value);
    this.writes.push({ key, value });
  }

  async list<Metadata = unknown>(
    _options?: KVNamespaceListOptions,
  ): Promise<KVNamespaceListResult<Metadata>> {
    return { list_complete: true, keys: [], cacheStatus: null };
  }

  async getWithMetadata<Metadata = unknown>(
    key: string,
    options?: Partial<KVNamespaceGetOptions<undefined>>,
  ): Promise<KVNamespaceGetWithMetadataResult<string, Metadata>>;
  async getWithMetadata<Metadata = unknown>(
    key: string,
    type: "text",
  ): Promise<KVNamespaceGetWithMetadataResult<string, Metadata>>;
  async getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(
    key: string,
    type: "json",
  ): Promise<KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>>;
  async getWithMetadata<Metadata = unknown>(
    key: string,
    type: "arrayBuffer",
  ): Promise<KVNamespaceGetWithMetadataResult<ArrayBuffer, Metadata>>;
  async getWithMetadata<Metadata = unknown>(
    key: string,
    type: "stream",
  ): Promise<KVNamespaceGetWithMetadataResult<ReadableStream, Metadata>>;
  async getWithMetadata<Metadata = unknown>(
    key: string,
    options: KVNamespaceGetOptions<"text">,
  ): Promise<KVNamespaceGetWithMetadataResult<string, Metadata>>;
  async getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(
    key: string,
    options: KVNamespaceGetOptions<"json">,
  ): Promise<KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>>;
  async getWithMetadata<Metadata = unknown>(
    key: string,
    options: KVNamespaceGetOptions<"arrayBuffer">,
  ): Promise<KVNamespaceGetWithMetadataResult<ArrayBuffer, Metadata>>;
  async getWithMetadata<Metadata = unknown>(
    key: string,
    options: KVNamespaceGetOptions<"stream">,
  ): Promise<KVNamespaceGetWithMetadataResult<ReadableStream, Metadata>>;
  async getWithMetadata<Metadata = unknown>(
    key: string[],
    type: "text",
  ): Promise<Map<string, KVNamespaceGetWithMetadataResult<string, Metadata>>>;
  async getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(
    key: string[],
    type: "json",
  ): Promise<Map<string, KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>>>;
  async getWithMetadata<Metadata = unknown>(
    key: string[],
    options?: Partial<KVNamespaceGetOptions<undefined>>,
  ): Promise<Map<string, KVNamespaceGetWithMetadataResult<string, Metadata>>>;
  async getWithMetadata<Metadata = unknown>(
    key: string[],
    options: KVNamespaceGetOptions<"text">,
  ): Promise<Map<string, KVNamespaceGetWithMetadataResult<string, Metadata>>>;
  async getWithMetadata<ExpectedValue = unknown, Metadata = unknown>(
    key: string[],
    options: KVNamespaceGetOptions<"json">,
  ): Promise<Map<string, KVNamespaceGetWithMetadataResult<ExpectedValue, Metadata>>>;
  async getWithMetadata(_key: string | string[], _options?: unknown): Promise<unknown> {
    return Array.isArray(_key) ? new Map() : { value: null, metadata: null, cacheStatus: null };
  }

  async delete(_key: string): Promise<void> {}
}

function context(
  cache: MemoryCache | null,
  waitUntil: (promise: Promise<unknown>) => void,
): WebsiteCacheContext {
  return { cache, waitUntil };
}

const isString = (value: unknown): value is string => typeof value === "string";

const channels: ReleaseChannels = {
  stable: {
    version: "0.2.5",
    linuxAppImageAsset: "Paseo-x86_64.AppImage",
    windowsX64Asset: "Paseo-Setup-0.2.5.exe",
    windowsArm64Asset: null,
  },
  nightly: null,
};

describe("getBlockingColdCache", () => {
  it("fetches and persists a value when the cache is empty", async () => {
    const cache = new MemoryCache();
    const waitUntil = vi.fn();
    const result = await getBlockingColdCache({
      context: context(cache, waitUntil),
      key: "example",
      isValue: isString,
      fetchFresh: async () => "fresh",
    });

    expect(result).toBe("fresh");
    expect(cache.writes).toHaveLength(1);
    expect(JSON.parse(cache.values.get("example") ?? "{}")).toMatchObject({ value: "fresh" });
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it("returns a fresh cached value without scheduling a refresh", async () => {
    const cache = new MemoryCache();
    cache.seed("example", { fetchedAt: Date.now(), value: "cached" });
    const waitUntil = vi.fn();

    await expect(
      getBlockingColdCache({
        context: context(cache, waitUntil),
        key: "example",
        isValue: isString,
        fetchFresh: async () => "unexpected",
      }),
    ).resolves.toBe("cached");
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it("serves stale data immediately and refreshes it in the background", async () => {
    const cache = new MemoryCache();
    cache.seed("example", {
      fetchedAt: Date.now() - GITHUB_CACHE_TTL_MS - 1,
      value: "stale",
    });
    const refresh = Promise.resolve("fresh");
    const waitUntil = vi.fn((promise: Promise<unknown>) => void promise);

    await expect(
      getBlockingColdCache({
        context: context(cache, waitUntil),
        key: "example",
        isValue: isString,
        fetchFresh: async () => refresh,
      }),
    ).resolves.toBe("stale");
    await Promise.resolve();
    expect(waitUntil).toHaveBeenCalledOnce();
    expect(JSON.parse(cache.values.get("example") ?? "{}")).toMatchObject({ value: "fresh" });
  });

  it("ignores refresh failures after serving stale data", async () => {
    const cache = new MemoryCache();
    cache.seed("example", { fetchedAt: 0, value: "stale" });
    const waitUntil = vi.fn((promise: Promise<unknown>) => void promise);

    await expect(
      getBlockingColdCache({
        context: context(cache, waitUntil),
        key: "example",
        isValue: isString,
        fetchFresh: async () => {
          throw new Error("upstream unavailable");
        },
      }),
    ).resolves.toBe("stale");
    expect(waitUntil).toHaveBeenCalledOnce();
    expect(JSON.parse(cache.values.get("example") ?? "{}")).toMatchObject({ value: "stale" });
  });

  it("ignores malformed cached envelopes and fetches a valid value", async () => {
    const cache = new MemoryCache();
    cache.seed("example", { fetchedAt: "not a timestamp", value: "cached" });

    await expect(
      getBlockingColdCache({
        context: context(cache, vi.fn()),
        key: "example",
        isValue: isString,
        fetchFresh: async () => "replacement",
      }),
    ).resolves.toBe("replacement");
  });
});

describe("release metadata cache validators", () => {
  it("accepts valid cached release channels and Android versions", async () => {
    const cache = new MemoryCache();
    cache.seed("github-release:v5", { fetchedAt: Date.now(), value: channels });
    cache.seed("github-android-release:v1", { fetchedAt: Date.now(), value: "0.2.5" });
    const waitUntil = vi.fn();

    await expect(getReleaseChannels(context(cache, waitUntil))).resolves.toEqual(channels);
    await expect(getLatestAndroidVersion(context(cache, waitUntil))).resolves.toBe("0.2.5");
    expect(waitUntil).not.toHaveBeenCalled();
  });
});
