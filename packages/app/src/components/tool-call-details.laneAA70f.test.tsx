/** @vitest-environment jsdom */
import React from "react";
import type { ToolCallDetail } from "@getpaseo/protocol/agent-types";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

function hostElement(
  tagName: "div" | "span",
  props: Record<string, unknown>,
  children?: React.ReactNode,
) {
  const {
    style: _style,
    dataSet: _dataSet,
    selectable: _selectable,
    nestedScrollEnabled: _nestedScrollEnabled,
    showsVerticalScrollIndicator: _showsVerticalScrollIndicator,
    showsHorizontalScrollIndicator: _showsHorizontalScrollIndicator,
    contentContainerStyle: _contentContainerStyle,
    horizontal: _horizontal,
    ...domProps
  } = props;
  return React.createElement(tagName, domProps, children);
}

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return {
    ...actual,
    View: (props: Record<string, unknown>) =>
      hostElement("div", props, props.children as React.ReactNode),
    Text: (props: Record<string, unknown>) =>
      hostElement("span", props, props.children as React.ReactNode),
    ScrollView: (props: Record<string, unknown>) =>
      hostElement("div", props, props.children as React.ReactNode),
  };
});

vi.mock("react-native-gesture-handler", () => ({
  ScrollView: (props: Record<string, unknown>) =>
    hostElement("div", props, props.children as React.ReactNode),
}));

vi.mock("react-native-unistyles", () => {
  const theme = {
    spacing: { 1: 4, 2: 8, 3: 12, 4: 16 },
    colors: {
      foreground: "#fff",
      foregroundMuted: "#aaa",
      destructive: "#f00",
      border: "#333",
      surface1: "#111",
      surface2: "#222",
      surface3: "#333",
    },
    borderWidth: { 1: 1 },
    borderRadius: { base: 4, full: 999 },
    fontFamily: { mono: "monospace", ui: "system" },
    fontSize: { sm: 12, base: 14, code: 13 },
    fontWeight: { semibold: "600" },
  };
  return {
    StyleSheet: {
      create: (factory: (value: typeof theme) => unknown) => factory(theme),
    },
  };
});

vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/styles/unistyles-inline-style", () => ({
  inlineUnistylesStyle: (style: unknown) => style,
}));
vi.mock("@/utils/diff-highlight", () => ({
  highlightDiffLines: (lines: unknown[]) => lines,
  useHighlightedDiffLines: (lines: unknown[]) => lines,
}));
vi.mock("@/components/highlighted-content", () => ({
  HighlightedLines: ({
    lines,
  }: {
    lines: Array<{
      key: string;
      tokens: Array<{ key: string; token: { text: string } }>;
    }>;
  }) =>
    React.createElement(
      "span",
      null,
      lines.map((line) =>
        React.createElement(
          "span",
          { key: line.key },
          line.tokens.map((token) => token.token.text).join(""),
        ),
      ),
    ),
}));
vi.mock("@/components/diff-viewer", () => ({
  DiffViewer: ({ diffLines }: { diffLines: Array<{ content: string }> }) =>
    React.createElement("pre", null, diffLines.map((line) => line.content).join("\n")),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { ToolCallDetailsContent } from "./tool-call-details";

const shellDetail: ToolCallDetail = {
  type: "shell",
  command: "printf 'ready'\n",
  output: "ready\nfinished",
};
const readDetail: ToolCallDetail = {
  type: "read",
  filePath: "/tmp/app.ts",
  content: "const answer = 42;\nreturn answer;",
};
const writeDetail: ToolCallDetail = {
  type: "write",
  filePath: "/tmp/output.ts",
  content: "first line\nsecond line",
};
const fetchDetail: ToolCallDetail = {
  type: "fetch",
  url: "https://example.test/api",
  result: "status: 200\nbody: ok",
};
const searchDetail: ToolCallDetail = {
  type: "search",
  query: "needle",
  content: "src/a.ts:1: needle",
  filePaths: ["src/a.ts", "src/b.ts"],
  webResults: [
    { title: "Reference", url: "https://example.test/reference" },
    { title: "Guide", url: "https://example.test/guide" },
  ],
  annotations: ["match is exact", "search was truncated"],
};
const plainTextDetail: ToolCallDetail = {
  type: "plain_text",
  label: "log",
  text: "line one\n\nline three",
};
const unknownDetail: ToolCallDetail = {
  type: "unknown",
  input: { path: "src/index.ts", count: 2 },
  output: { matched: true, files: ["src/index.ts", "src/app.ts"] },
};
const subAgentDetail: ToolCallDetail = {
  type: "sub_agent",
  childSessionId: "child-123",
  subAgentType: "explore",
  description: "find the implementation",
  log: "\n[read_file] src/app.ts\n[search-web] docs\nremaining activity",
};
const editDetail: ToolCallDetail = {
  type: "edit",
  filePath: "/tmp/config.txt",
  oldString: "mode=old",
  newString: "mode=new",
};

describe("ToolCallDetailsContent visible tool-call states", () => {
  afterEach(() => {
    cleanup();
  });

  it("shows the empty state and the three-line loading skeleton", () => {
    const empty = render(<ToolCallDetailsContent />);
    expect(empty.container.textContent).toBe("toolCallDetails.empty");
    empty.unmount();

    const loading = render(<ToolCallDetailsContent showLoadingSkeleton />);
    expect(loading.container.textContent).toBe("");
    expect(loading.container.querySelectorAll("div").length).toBe(4);
  });

  it("renders a shell command followed by its output with the shell prompt", () => {
    const { container } = render(<ToolCallDetailsContent detail={shellDetail} />);

    expect(container.textContent).toBe("$ printf 'ready'\n\nready\nfinished");
  });

  it("renders read and write content as ordered visible source lines", () => {
    const read = render(<ToolCallDetailsContent detail={readDetail} />);
    expect(
      Array.from(read.container.querySelectorAll("span > span"), (line) => line.textContent),
    ).toEqual(["const answer = 42;", "return answer;"]);
    read.unmount();

    const write = render(<ToolCallDetailsContent detail={writeDetail} />);
    expect(write.container.textContent).toBe("first line\nsecond line");
  });

  it("renders fetched URLs and results in their source order", () => {
    const { container } = render(<ToolCallDetailsContent detail={fetchDetail} />);

    expect(container.textContent).toBe("https://example.test/api\n\nstatus: 200\nbody: ok");
  });

  it("renders search content, file paths, web results, and annotations", () => {
    const { container } = render(<ToolCallDetailsContent detail={searchDetail} />);

    expect(container.textContent).toBe(
      "src/a.ts:1: needle" +
        "src/a.ts\nsrc/b.ts" +
        "Reference\nhttps://example.test/reference\n\nGuide\nhttps://example.test/guide" +
        "match is exact\n\nsearch was truncated",
    );
  });

  it("renders plain text without changing its line breaks", () => {
    const { container } = render(<ToolCallDetailsContent detail={plainTextDetail} />);

    expect(container.textContent).toBe("line one\n\nline three");
  });

  it("renders unknown input and output under their visible translated headings", () => {
    const { container } = render(
      <ToolCallDetailsContent toolName="custom_tool" detail={unknownDetail} />,
    );

    expect(container.textContent).toBe(
      'toolCallDetails.input{\n  "path": "src/index.ts",\n  "count": 2\n}toolCallDetails.output{\n' +
        '  "matched": true,\n  "files": [\n    "src/index.ts",\n    "src/app.ts"\n  ]\n}',
    );
  });

  it("renders the explicit empty state when sub-agent details have no inline section", () => {
    const { container } = render(<ToolCallDetailsContent detail={subAgentDetail} />);

    expect(container.textContent).toBe("toolCallDetails.empty");
  });

  it("renders an edit diff and keeps operation errors visible after the detail", () => {
    const { container } = render(
      <ToolCallDetailsContent
        detail={editDetail}
        errorText="command exited with status 1"
        loadErrorText="detail refresh failed"
      />,
    );

    expect(container.textContent).toBe(
      "-mode=old\n+mode=newtoolCallDetails.errorcommand exited with status 1" +
        "toolCallDetails.errordetail refresh failed",
    );
  });
});
