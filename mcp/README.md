# QianDaoLake 项目 MCP

在受信任的项目目录执行 `npm ci`，用 Node 22.20 或更高版本启动。两个入口都走本机 stdio，按需注册；无需给 Agent 配置发布后台密码。把下面的 `/path/to/QianDaoLake` 换成包含这两个入口的项目绝对路径：

```json
{
  "mcpServers": {
    "qiandaolake-release": {
      "command": "node",
      "args": ["/path/to/QianDaoLake/mcp/release/index.mjs"]
    },
    "qiandaolake-dev": {
      "command": "node",
      "args": ["/path/to/QianDaoLake/mcp/dev/index.mjs"]
    }
  }
}
```

也可以在仓库根目录运行 `npm run --silent mcp:release` 或 `npm run --silent mcp:dev`。保留 `--silent`，以免 npm 的启动信息混入 JSON-RPC。

- [发布管理](release/README.md)：连接发布机的审批服务。构建源由发布后台决定。
- [开发版](dev/README.md)：构建入口文件所在的工作区，包含未提交修改。要测其他工作树，指向那个工作树的入口，改变调用方的工作目录不会切换代码。
