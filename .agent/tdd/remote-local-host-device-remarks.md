# 设备列表备注与 Agent 设备定位 TDD 证据

## 结论

设置 → 设备列表增加设备备注：只有当前 Host 上 `clientName` 对应 `admin` 角色的客户端可以修改，
备注对能够查看设备列表的所有客户端可见。备注按本地设备的稳定 `source.key` 存在当前 Host 的
`device-remarks.json` 中，不随反向链路重连、daemon 重启或设备注册替换丢失。

Agent 的 Host 工具仍然接受原始 `serverId`，并额外支持设备名称（registration label）或管理员设置的
备注。匹配忽略首尾空格和大小写；同一设备的多条注册会去重；多个不同设备匹配时返回歧义错误，
要求调用方使用 `list_hosts` 返回的 `serverId`。

## 行为矩阵

| 场景                     | 期望行为                                                                  | 覆盖                                                  |
| ------------------------ | ------------------------------------------------------------------------- | ----------------------------------------------------- |
| 旧版 Host / 设备 payload | `remark` 为可选字段，旧数据仍可解析                                       | `packages/protocol/src/hosts.devices.test.ts`         |
| 修改备注 RPC             | 支持设置、清空、长度上限 256；接入会话消息联合与权限表                    | `hosts.devices.test.ts`、服务端类型检查               |
| 管理员修改备注           | 服务端将 `clientName` 解析为 Host 的 `admin` 角色后允许修改               | `hosts.e2e.test.ts`                                   |
| 普通成员修改备注         | 服务端返回 `permission_denied`，备注不变                                  | `hosts.e2e.test.ts`                                   |
| 备注所有人可见           | 未创建该注册的其他客户端调用 `listHostDevices` 也能看到备注               | `hosts.e2e.test.ts`                                   |
| 备注持久化               | daemon 重启、设备注册移除后使用同 `sourceKey` 重新注册，备注仍在          | `hosts.e2e.test.ts`                                   |
| 设备列表 UI 只读         | 普通成员看到备注，不看到编辑按钮                                          | `host-devices-page.test.tsx`                          |
| 设备列表 UI 编辑         | 管理员打开备注弹窗，可修改或清空，成功后刷新列表；失败保留弹窗和错误      | `host-devices-page.test.tsx`                          |
| 旧 Host 能力门控         | Host 未声明 `hostDeviceRemarks` 时不显示编辑入口                          | `host-devices-page.test.tsx`                          |
| 清空备注                 | 弹窗允许空值，提交时规范化为 `null`                                       | `rename-modal.test.tsx`、`host-devices-page.test.tsx` |
| Agent 按备注定位         | `inspect_local_runtime` 等 Host 工具接受备注并解析到本地设备 `serverId`   | `hosts.e2e.test.ts`、`host-operations/index.test.ts`  |
| Agent 按设备名定位       | Host 工具接受 registration label 并解析到 `serverId`                      | `hosts.e2e.test.ts`、`host-operations/index.test.ts`  |
| Agent 消歧               | 同名/同备注的不同设备抛出歧义错误；同一设备重复注册去重                   | `host-operations/index.test.ts`                       |
| Agent 离线设备           | 命中但没有可用 `serverId` 时返回明确离线/未连接错误                       | `host-operations/index.test.ts`                       |
| Agent 兼容旧调用         | 未命中名称时保留原始 `serverId` 交由现有路由报错；缺省仍指向当前 Host     | `host-operations/index.test.ts`                       |
| 文件传输目标             | `send_file_to_agent` 同样解析名称/备注，并继续携带当前发送者 `clientName` | 服务端类型检查、`mcp-server.test.ts`                  |
| 文档                     | 记录备注权限、可见性、持久化和 Agent 解析规则                             | `docs/connected-hosts.md`、`docs/local-jobs.md`       |

## 红证据

1. 协议测试先写 `HostSummarySchema` / `HostDeviceSummarySchema` 保留 `remark` 和新 RPC 解析，运行
   `npx vitest run src/hosts.devices.test.ts --bail=1`，实际 `HostSummarySchema.parse` 丢弃了 `remark`
   （收到 `undefined`，期望 `"Office Mac"`）。
2. 服务端 E2E 先断言设备列表初始备注为 `null`，运行
   `npx vitest run src/server/connected-hosts/hosts.e2e.test.ts --bail=1 -t "host admins edit device remarks"`，
   实际 `device.remark` 为 `undefined`。
3. Agent 解析测试先导入 `resolveHostDestination` 并覆盖名称、备注、歧义和离线场景，运行
   `npx vitest run src/server/agent/host-operations/index.test.ts --bail=1 -t "resolves device destinations"`，
   实际报错 `resolveHostDestination is not a function`。

## 绿证据

- 协议：`npx vitest run src/hosts.devices.test.ts --bail=1` -> 5 passed。
- 服务端设备备注与 Agent 定位：
  `npx vitest run src/server/connected-hosts/hosts.e2e.test.ts --bail=1 -t "host admins edit device remarks|device remarks survive|agent tools resolve a local device|local host sharing"` -> 5 passed。
- Agent 目标解析：`npx vitest run src/server/agent/host-operations/index.test.ts --bail=1` -> 6 passed。
- MCP 工具回归：`npx vitest run src/server/agent/mcp-server.test.ts --bail=1 -t "send_file_to_agent MCP tool|list_hosts MCP tool|local job MCP tools"` -> 4 passed。
- 客户端 UI/模型：`npx vitest run src/screens/settings/host-devices-page.test.tsx src/screens/settings/host-devices-model.test.ts src/components/rename-modal.test.tsx src/i18n/resources.test.ts --project unit --bail=1` -> 57 passed。
- 类型检查：`npm run typecheck --workspace=@getpaseo/server`、`npm run typecheck --workspace=@getpaseo/app` -> passed。
- 格式化与 lint：`npm run format:files`、`npm run lint` -> 0 warnings，0 errors。

## 变异敏感性

1. 让 `ConnectedHosts.canEditDeviceRemarks` 恒返回 `true`，普通成员修改备注的 E2E 断言失败（返回成功而不是 `permission_denied`）；恢复后通过。
2. 让 `ConnectedHosts.remarkFor` 恒返回 `null`，管理员设置备注后的设备列表断言失败（收到 `null` 而不是 `"Design Mac"`）；恢复后通过。
3. 让 `resolveHostDestination` 直接返回原始输入，设备名称解析测试失败（收到 `"office mac"` 而不是 `"srv_office"`）；恢复后通过。
4. 让设备列表 UI 恒允许编辑，成员只读用例失败（成员页面出现了编辑按钮）；恢复后通过。

## 未验证范围

- 未在真实 Electron/移动端安装包中做最终视觉验收；本次覆盖组件 DOM、运行时协议、服务端隔离 daemon E2E 和 MCP 端到端。
- 设备列表通过现有 5 秒轮询/刷新同步备注，没有新增即时推送协议；多客户端实时刷新间隔内可能短暂显示旧备注。
- `admin` 判定复用当前 Host 的 `admin/roles.json`（与 `daemon.get_status.clientRole` 一致），不是新的 daemon 权限层。
- 完整 `hosts.e2e.test.ts` 在 v0.14.7 `main` 基线上仍有既有的 local job 用例失败，与本次改动无关，未纳入本次提交。
