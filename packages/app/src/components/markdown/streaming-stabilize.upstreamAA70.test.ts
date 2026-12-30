import { describe, expect, it } from "vitest";
import {
  createStreamingMarkdownStabilizer,
  PENDING_MARKDOWN_LINK,
  stabilizeStreamingMarkdown,
} from "./streaming-stabilize";
import { prepareMarkdownSource } from "./source";

describe("merged streaming stabilizer rendering contract", () => {
  it("keeps an incomplete CJK link visible but inert, then restores the authored link on completion", () => {
    const stabilizer = createStreamingMarkdownStabilizer();
    const pending = stabilizer.stabilize("查看[构建说明");
    expect(pending).toBe(`查看[构建说明](${PENDING_MARKDOWN_LINK})`);

    const completed = stabilizer.stabilize("查看[构建说明](https://example.test/build)");
    expect(completed).toBe("查看[构建说明](https://example.test/build)");
    expect(stabilizeStreamingMarkdown(completed)).toBe(completed);
  });

  it("stabilizes incomplete emphasis and restores the exact source after closure", () => {
    const stabilizer = createStreamingMarkdownStabilizer();
    expect(stabilizer.stabilize("状态 **处理中")).toBe("状态 **处理中**");
    expect(stabilizer.stabilize("状态 **处理中**，完成")).toBe("状态 **处理中**，完成");
  });

  it("keeps escaped punctuation and literal code markers unchanged", () => {
    const source = "路径 \\[文档\\] 与 `未完成代码";
    expect(stabilizeStreamingMarkdown(source)).toBe("路径 \\[文档\\] 与 `未完成代码`");
    expect(stabilizeStreamingMarkdown("路径 \\[文档\\] 与 `已完成`")).toBe(
      "路径 \\[文档\\] 与 `已完成`",
    );
  });

  it("resegments a nested list fence when the enclosing list closes", () => {
    const stabilizer = createStreamingMarkdownStabilizer();
    const partial = stabilizer.stabilize("- 脚本：\n  ```sh\n  echo ok");
    expect(partial).toContain("```sh\n  echo ok");
    const recovered = stabilizer.stabilize("- 脚本：\n  ```sh\n  echo ok\n  ```\n\n正文");
    expect(recovered).toBe("- 脚本：\n  ```sh\n  echo ok\n  ```\n\n正文");
  });

  it("preserves a complex table while the following row is incomplete", () => {
    const stabilizer = createStreamingMarkdownStabilizer();
    const source = "| 名称 | 值 |\n| --- | --- |\n| 一 | `未完成";
    expect(stabilizer.stabilize(source)).toBe("| 名称 | 值 |\n| --- | --- |\n");
    expect(stabilizer.stabilize(`${source}\` |\n\n完成`)).toBe(
      "| 名称 | 值 |\n| --- | --- |\n| 一 | `未完成` |\n\n完成",
    );
  });

  it("rolls back after non-append edits and resumes monotonic stabilization", () => {
    const stabilizer = createStreamingMarkdownStabilizer();
    const first = stabilizer.stabilize("第一段\n\n第二段");
    expect(first).toBe("第一段\n\n第二段");
    const edited = stabilizer.stabilize("第一段被改写\n\n第二段");
    expect(edited).toBe("第一段被改写\n\n第二段");
    expect(stabilizer.stabilize("第一段被改写\n\n第二段\n\n第三段")).toBe(
      "第一段被改写\n\n第二段\n\n第三段",
    );
  });

  it("keeps a partially closed CJK fence stable while later content arrives", () => {
    const stabilizer = createStreamingMarkdownStabilizer();
    const first = stabilizer.stabilize("说明\n\n```ts\nconst 值 = 1;");
    expect(first).toContain("```ts\nconst 值 = 1;");

    const recovered = stabilizer.stabilize("说明\n\n```ts\nconst 值 = 1;\n```\n\n后续内容");
    expect(recovered).toBe("说明\n\n```ts\nconst 值 = 1;\n```\n\n后续内容");
    expect(prepareMarkdownSource(recovered).render()).toBe(recovered);
  });
});
