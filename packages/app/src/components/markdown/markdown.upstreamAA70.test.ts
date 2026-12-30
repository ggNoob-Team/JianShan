import { describe, expect, it } from "vitest";
import { prepareMarkdownSource } from "./source";
import { createStreamingMarkdownSplitter } from "./streaming";

describe("merged enriched Markdown CJK and streaming contract", () => {
  it("keeps CJK inline-code paths literal while recognizing them as file links", () => {
    const path = "src/组件/入口文件.ts";
    const prepared = prepareMarkdownSource(`查看 \`${path}\` 并保留 ${path}`, "/workspace");

    expect(prepared.linkRecognition.inlineCode.test(path)).toBe(true);
    expect(prepared.render()).toBe(`查看 \`${path}\` 并保留 ${path}`);
    expect(prepared.linkSource(path, "inline-code")).toEqual({
      href: path,
      text: path,
      sourceType: "inline-code",
    });
  });

  it("keeps mixed CJK prose, fences, and tables stable through every streaming prefix", () => {
    const source = [
      "前言：保留 `src/组件/入口文件.ts`。",
      "",
      "| 名称 | 状态 |",
      "| --- | --- |",
      "| 编译 | 完成 |",
      "",
      "```ts",
      "const 值 = 1;",
      "```",
      "",
      "结尾仍在生成。",
    ].join("\n");

    const splitStreamingMarkdown = createStreamingMarkdownSplitter();
    let previousHeadLength = 0;
    for (let end = 0; end <= source.length; end += 1) {
      const prefix = source.slice(0, end);
      const split = splitStreamingMarkdown(prefix);
      expect(split.head.join("") + split.tail, `prefix ${end}`).toBe(prefix);
      const headLength = split.head.join("").length;
      expect(headLength, `prefix ${end}`).toBeGreaterThanOrEqual(previousHeadLength);
      previousHeadLength = headLength;
    }
    expect(previousHeadLength).toBeLessThan(source.length);
  });

  it("preserves CJK inline code and authored titles while adapting standalone images", () => {
    const source = [
      '[入口](/workspace/src/组件/入口文件.ts "源文件")',
      "",
      "前：",
      "![截图](assets/截图.png)",
      "后。",
      "",
      "`日本語/設定.json`",
    ].join("\n");
    const prepared = prepareMarkdownSource(source, "/workspace");

    expect(prepared.render(new Map([["assets/截图.png", "blob:screenshot"]]))).toBe(
      [
        '[入口](/workspace/src/组件/入口文件.ts "源文件")',
        "",
        "前：",
        "",
        "![截图](<blob:screenshot>)",
        "",
        "后。",
        "",
        "`日本語/設定.json`",
      ].join("\n"),
    );
  });
});
