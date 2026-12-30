import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentPageIcon } from "./agent-page-icon";

describe("AgentPageIcon", () => {
  it("renders the catalog icon for a named agent", () => {
    const html = renderToStaticMarkup(
      createElement(AgentPageIcon, { slug: "codex", className: "size-6" }),
    );

    expect(html).toContain('class="size-6"');
    expect(html).toContain("<svg");
    expect(html).toContain('aria-hidden="true"');
  });

  it("renders a vendored mark when the agent is not in the shared icon map", () => {
    const html = renderToStaticMarkup(createElement(AgentPageIcon, { slug: "cortex-code" }));

    expect(html).toContain("<span");
    expect(html).toContain("inline-flex");
    expect(html).toContain("<svg");
  });

  it("falls back to a bot mark for an unknown slug", () => {
    const html = renderToStaticMarkup(createElement(AgentPageIcon, { slug: "not-a-real-agent" }));

    expect(html).toContain("<svg");
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('stroke-width="1.5"');
  });
});
