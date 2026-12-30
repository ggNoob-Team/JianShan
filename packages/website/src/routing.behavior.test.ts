import { vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => undefined }));

import { describe, expect, it } from "vitest";
import { createMemoryHistory } from "@tanstack/react-router";
import { getRouter } from "./router";

describe("website router", () => {
  it("builds the English download route without a language prefix", () => {
    const router = getRouter();
    router.update({ history: createMemoryHistory({ initialEntries: ["/"] }) });
    const location = router.buildLocation({ to: "/{-$locale}/download" });

    expect(location.pathname).toBe("/download");
    expect(location.search).toEqual({});
  });

  it("builds a localized download route and retains its beta channel search", () => {
    const router = getRouter();
    router.update({ history: createMemoryHistory({ initialEntries: ["/"] }) });
    const location = router.buildLocation({
      to: "/{-$locale}/download",
      params: { locale: "zh-CN" },
      search: { channel: "nightly" },
    });

    expect(location.pathname).toBe("/zh-CN/download");
    expect(location.search).toEqual({ channel: "nightly" });
  });
});
