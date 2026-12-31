# qiandaolake-dev

按[项目 MCP 配置](../README.md)注册。只在受信任的工作树启用：打包会执行本地项目脚本，并重建 `packages/app/dist`。构建过程中不要切分支、修改输入或在同一工作树手动打包。

1. `dev_check({})` 返回工作树、分支、提交、未提交标记、版本和本地构建条件。`devSigningFile` 仅表示配置文件存在，不代表证书有效。
2. `dev_build({"target":"harmony"})` 生成未签名 HAP、校验内置资源并导出 DevEco ZIP。真机使用 [DevEco 自动签名或独立 Dev 签名](../../docs/harmonyos.md#remote-development)。要求本机签名时传 `"sign":true`，缺少配置时会拒绝，不会使用正式版证书。
3. 在 Apple Silicon Mac 上用 `dev_build({"target":"macos","buildTag":"DEV005"})` 生成本地 DMG 并校验应用和磁盘映像。编号是示例，先核对[已发布编号](../../docs/development.md#packaged-dev-desktop-edition)。本机只能检查当前门户源码和本地输出。工具不上传、不安装、不发布。
4. `dev_build` 返回 `id` 后可以断开客户端。调用 `dev_build_status({"id":"<构建 UUID>"})` 查询步骤、状态和本机日志路径。`success` 后用 `dev_artifacts` 传相同参数重新核验 SHA-256。两个查询省略 `id` 时使用最近一次任务。记录和产物保存在 `.dev/mcp-dev/<id>/`，删除工作树前请取走需要的文件。

`dev_hot_check({})` 校验固定网关的证书、页面入口和 `/hot` 订阅。网关主机无法回连公网 IP 时，在启动 MCP 的环境中指定 `QDL_ASSET_BIND` 为可连接的隧道网卡 IPv4 地址。工具不重启服务，也不修改源码；收到订阅确认不能证明设备已渲染某次改动。
