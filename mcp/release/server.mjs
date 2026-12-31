import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { targets, tagPattern } from "../../scripts/release-console/plan.mjs";
import { call } from "../../scripts/release-console/transport.mjs";
import { tool } from "../tool.mjs";

const channels = Object.keys(targets);
const proposal = {
  tag: z.string().regex(tagPattern).describe("正式版本，例如 v1.2.3"),
  selected: z
    .array(z.enum(channels))
    .min(1)
    .max(channels.length)
    .refine((keys) => new Set(keys).size === keys.length, "发布渠道不可重复"),
};
const batch = { batch: z.uuid().optional() };

export function createReleaseServer(socket = "/run/qdl-release-mcp.sock") {
  const server = new McpServer({ name: "qiandaolake-release", version: "1.0.0" });
  for (const [name, description, input, readOnly] of [
    [
      "release_check",
      "预检 main、版本冲突、未提交变更及构建条件。harmony 为 AGC 邀请测试。",
      proposal,
      true,
    ],
    ["release_list", "列出可选渠道、待审批计划与近期发布记录", {}, true],
    ["release_status", "查询批次状态，省略 batch 时查看最近一次", batch, true],
    ["release_logs", "查看批次各步骤的核验记录，省略 batch 时查看最近一次", batch, true],
    ["release_create", "创建待审批发布计划；必须由管理员在门户确认，不执行发布", proposal, false],
    [
      "release_retry",
      "为已失败的发布渠道创建待审批重试申请，不重试未知结果或重启服务",
      { batch: z.uuid() },
      false,
    ],
  ]) {
    tool(server, { name, description, input, readOnly }, (args) => call(socket, name, args));
  }
  return server;
}
