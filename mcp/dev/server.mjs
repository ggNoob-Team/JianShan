import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { tool } from "../tool.mjs";
import { buildStatus, checkDev, startBuild, verifyArtifacts } from "./build.mjs";
import { checkHot } from "./hot.mjs";

export function createDevServer() {
  const server = new McpServer({ name: "qiandaolake-dev", version: "1.0.0" });
  const job = { id: z.uuid().optional().describe("构建 ID，省略时使用本工作区最近一次构建") };
  tool(
    server,
    {
      name: "dev_check",
      description: "查看当前工作区、Dev 包版本、构建条件和默认热更新地址",
      readOnly: true,
    },
    checkDev,
  );
  tool(
    server,
    {
      name: "dev_hot_check",
      description: "检查固定开发网关的 TLS、前端入口及 /hot 订阅，不启动或重启服务",
      readOnly: true,
    },
    checkHot,
  );
  tool(
    server,
    {
      name: "dev_build",
      description:
        "在此受信任的工作区异步打包鸿蒙 Dev HAP 和 DevEco 工程，或在 Apple Silicon Mac 打包 Dev DMG。包含未提交修改，不安装、不发布。",
      input: {
        target: z.enum(["harmony", "macos"]),
        sign: z.boolean().optional().describe("仅鸿蒙：要求使用独立 Dev 签名，默认不签名"),
        buildTag: z
          .string()
          .regex(/^DEV\d{3,6}$/)
          .optional()
          .describe("仅 macOS 必填，使用递增编号，例如 DEV005"),
      },
      readOnly: false,
    },
    startBuild,
  );
  tool(
    server,
    {
      name: "dev_build_status",
      description: "查询开发包构建进度、步骤及本地日志路径",
      input: job,
      readOnly: true,
    },
    ({ id }) => buildStatus(id),
  );
  tool(
    server,
    {
      name: "dev_artifacts",
      description: "重新核验成功构建的文件，返回路径、大小和 SHA-256",
      input: job,
      readOnly: true,
    },
    ({ id }) => verifyArtifacts(id),
  );
  return server;
}
