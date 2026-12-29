#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { call } from "./transport.mjs";
import { targets, tagPattern } from "./plan.mjs";
const server = new McpServer({ name: "qiandaolake-release", version: "1.0.0" });
const proposal = {
  tag: z.string().regex(tagPattern),
  selected: z
    .array(z.enum(Object.keys(targets)))
    .min(1)
    .max(Object.keys(targets).length),
};
const batch = { batch: z.string().uuid().optional() };
for (const [name, description, inputSchema] of [
  ["release_check", "只读检查 main、版本冲突、未提交变更及构建条件", proposal],
  ["release_list", "列出可选渠道、待审批计划与近期发布记录", {}],
  ["release_status", "查询批次状态，省略 batch 时查看最近一次", batch],
  ["release_logs", "查看指定批次各步骤的核验记录", batch],
  ["release_create", "创建待审批发布计划；必须由管理员在门户确认，不执行发布", proposal],
  [
    "release_retry",
    "为已失败的发布渠道创建重试申请，不重试未知结果或重启服务",
    { batch: z.string().uuid() },
  ],
])
  server.registerTool(name, { description, inputSchema }, async (input) => {
    try {
      const result = await call("/run/qdl-release-mcp.sock", name, input);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error.message }] };
    }
  });
await server.connect(new StdioServerTransport());
