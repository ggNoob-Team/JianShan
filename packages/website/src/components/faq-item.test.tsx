import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FAQItem } from "./faq-item";

describe("FAQItem", () => {
  it("renders a native disclosure with its question and answer", () => {
    const html = renderToStaticMarkup(
      <FAQItem question="Where does Paseo run?">
        <p>On your machine.</p>
      </FAQItem>,
    );

    expect(html).toContain('<details class="group py-5');
    expect(html).toContain("Where does Paseo run?");
    expect(html).toContain("On your machine.");
    expect(html).toContain("group-open:hidden");
    expect(html).toContain("group-open:inline");
  });

  it("preserves structured answer content inside the answer region", () => {
    const html = renderToStaticMarkup(
      <FAQItem question="What can I review?">
        <ul>
          <li>Diffs</li>
          <li>Pull requests</li>
        </ul>
      </FAQItem>,
    );

    expect(html).toContain("<ul>");
    expect(html).toContain("<li>Diffs</li>");
    expect(html).toContain("<li>Pull requests</li>");
  });
});
