# 本机远程执行“只允许同用户控制” TDD 证据

## 结论

在“允许此远程 Host 使用这台设备”下新增“只允许同用户控制”开关，默认对已通过
`paseo daemon pair --name` 指定 `clientName` 的远程 Host 打开。远程 Host 在创建本地设备注册时记录
创建者的 `clientName`，打开路由时要求调用方携带相同 `clientName`；不同名称或未命名调用返回
`permission_denied`。关闭开关或旧版注册没有该字段时保持原有行为；配对链接没有 `--name` 时开关保持
关闭并提示重新配对，避免把本机锁死。

## 行为矩阵

| 场景                                  | 期望行为                                               | 覆盖                                                                |
| ------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------- |
| 远程 Host 已命名，共享关闭            | “只允许同用户控制”默认显示为打开                       | `remote-local-host-access-card.test.tsx`、`host-connection.test.ts` |
| 用户关闭/打开同用户控制               | 本地配置与远程 Host 注册元数据同步更新                 | `host-runtime.test.ts`、`connected-hosts/hosts.e2e.test.ts`         |
| 共享开启时切换同用户控制              | 只更新注册元数据，不重写连接或重启反向链路             | `host-runtime.test.ts`                                              |
| 共享关闭时修改同用户控制              | 只保存本地偏好，不调用远程 Host 更新                   | `host-runtime.test.ts`                                              |
| 共享开启后再次同步                    | 新注册和重连同步都携带最新 `onlySameUser`              | `host-runtime.test.ts`                                              |
| 远程 Host 的调用方 `clientName` 相同  | 正常打开路由                                           | `connected-hosts/hosts.e2e.test.ts`                                 |
| 远程 Host 的调用方 `clientName` 不同  | 打开路由返回 `permission_denied`                       | `connected-hosts/hosts.e2e.test.ts`                                 |
| 远程 Host 的调用方未设置 `clientName` | 打开路由返回 `permission_denied`                       | `connected-hosts/hosts.e2e.test.ts`                                 |
| 关闭同用户控制                        | 其他调用方可以打开路由                                 | `connected-hosts/hosts.e2e.test.ts`                                 |
| 旧版自动注册缺少 `onlySameUser`       | 保持原行为，不限制调用方                               | `connected-hosts/hosts.e2e.test.ts`                                 |
| 配对链接没有 `--name`                 | 开关禁用并显示需要重新配对的提示                       | `remote-local-host-access-card.test.tsx`、`host-connection.test.ts` |
| 保存同用户控制失败                    | 显示错误，开关保持原值                                 | `remote-local-host-access-card.test.tsx`                            |
| Agent 使用远端 Host                   | 路由携带当前发送者的 `clientName`，而不是 Agent 创建者 | `host-operations/index.test.ts`                                     |
| 文档                                  | 记录开关语义、`--name` 来源及非凭证边界                | `docs/connected-hosts.md`                                           |

## 红证据

功能开发阶段在集成分支先写失败测试再实现：

1. 服务端 E2E 运行 `npx vitest run src/server/connected-hosts/hosts.e2e.test.ts --bail=1 -t "local host sharing"`，
   不同 `clientName` 的调用实际返回成功（`promise resolved ... instead of rejecting`）。
2. 客户端运行时测试运行 `npx vitest run src/runtime/host-runtime.test.ts --project unit --bail=1 -t "local-host|registers the local daemon"`，
   注册元数据实际只有 `{ autoRegistered: "local" }`，缺少 `onlySameUser`。
3. UI 测试运行 `npx vitest run src/screens/settings/remote-local-host-access-card.test.tsx --project unit --bail=1`，
   实际找不到 `host-page-remote-local-host-same-user-switch`。

移植到 `origin/main`（v0.14.7）时保留相同测试矩阵，并按该基线补齐了
`withHostClientName` → `ToolHosts.use` → `ConnectedHosts.openRoute` 的 `clientName` 传播。

## 绿证据

- 客户端相关测试：
  `npx vitest run src/runtime/host-runtime.test.ts src/screens/settings/remote-local-host-access-card.test.tsx src/types/host-connection.test.ts src/i18n/resources.test.ts --project unit --bail=1` -> 195 passed。
- 服务端 Agent 路由测试：
  `npx vitest run src/server/agent/host-operations/index.test.ts --bail=1` -> 2 passed。
- 服务端 Host 路由相关测试：
  `npx vitest run src/server/connected-hosts/hosts.e2e.test.ts --bail=1 -t "local host sharing|host registrations are scoped|clients sharing a daemon cannot route another client's host|SDK host clients preserve ordinary permission RPC errors|ordinary routed APIs|routed authority is bounded"` -> 7 passed。
- 服务端类型检查：`npm run typecheck --workspace=@getpaseo/server` -> passed。
- App 类型检查：重新生成 `.expo/types` 路由类型缓存后，`npm run typecheck --workspace=@getpaseo/app` -> passed。
- 格式化与 lint：`npm run format:files`、`npm run lint` -> 0 warnings，0 errors。

## 变异敏感性

1. 让 `ConnectedHosts.allowsSameUser` 恒返回 `true`，同用户 E2E 用例在“另一种 `clientName` 应被拒绝”处失败；恢复后通过。
2. 让客户端注册元数据恒写 `onlySameUser: "true"`，运行时测试在关闭状态应写 `"false"` 的断言处失败；恢复后通过。
3. 从 `createToolHosts` 的 `openRoute` 输入中移除 `clientName`，Agent 路由测试实际收到 `[undefined]` 而非 `["Alice"]`；恢复后通过。

## 未验证范围

- 未启动真实 Electron/移动端安装包做最终视觉验收；本次覆盖组件 DOM、运行时和服务端隔离 daemon E2E。
- 未使用两套真实口令进行跨设备人工配对验证；`clientName` 的跨主机传播使用隔离 daemon E2E 与 Agent 路由单测覆盖。
- 完整 `hosts.e2e.test.ts` 在 v0.14.7 `main` 基线上有一个既有失败
  `a remote client inspects and runs a local job through a connected host`（缺少命名身份时创建 workspace 被拒绝），
  与本次同用户开关改动无关，未纳入本次提交。
- `clientName` 仍是客户端声明值，本次只是路由策略，不替代配对凭证认证。
