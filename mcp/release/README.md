# qiandaolake-release

在[发布后台](../../docs/manual-packaging.md#portal-host)所在的机器上，用能访问 `/run/qdl-release-mcp.sock` 的账号启动 [stdio 服务](../README.md)。不需要开放网络端口。原入口 `scripts/release-console/mcp.mjs` 仍可用。

1. 调用 `release_list({})` 查看渠道、待审批计划和最近的批次。
2. 调用 `release_check({"tag":"v1.2.3","selected":["harmony"]})` 预检。检查阻断原因、未合并变更及目标版本。`harmony` 是[华为邀请测试](../../docs/manual-packaging.md#harmonyos-invitation-tests)，开发版 HAP 请用 [Dev MCP](../dev/README.md)。
3. 确认需求后用相同参数调用 `release_create`。返回的 `id` 是申请号。管理员在返回的门户地址加载计划，重新预检并批准。
4. 用 `release_list` 取得实际 `batch`，传给 `release_status` 或 `release_logs`。省略 `batch` 时查询最近批次，不一定是自己的申请。
5. `release_retry({"batch":"<批次 UUID>"})` 只为失败渠道提出重试申请。结果未知时先在门户核对。

MCP 不执行审批、上传密钥或重启。申请调用中断时先查 `release_list`，避免重复提交。
