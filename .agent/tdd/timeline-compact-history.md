# 历史页精简工具详情与按需拉取 TDD 证据

## 结论

历史 `before` 页在 daemon 声明 `agentTimelineLazyToolDetails` 后请求 `toolDetailMode: "summary"`。服务端只在响应序列化边界裁剪工具详情中的重内容，保留身份、状态、路径、命令、计数等摘要字段，并用 `detailOmitted: true` 标记；完整 timeline 与持久化行不变。用户展开工具时，App 调用 `agent.timeline.get_item_detail.request` 按 epoch + cursor + 工具身份取回完整 projected entry，放进独立有界 LRU，不推进分页 cursor，也不重写时间线副本。

## 行为矩阵

| 场景                 | 期望行为                                                                                                                                                     | 覆盖                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| 新 daemon 历史页请求 | `before` 请求携带 `toolDetailMode: "summary"`；旧 daemon 或未声明能力时保持原请求                                                                            | `messages.timeline-paging.test.ts`、`daemon-client.test.ts`、`timeline-sync-plan.test.ts`、`use-load-older-agent-history.test.ts` |
| 服务端历史页裁剪     | 保留工具身份、状态、摘要字段；裁掉 shell/read/write/edit/search/fetch/sub-agent/worktree/plain-text/unknown 重内容与 agentMessage 文本；标记 `detailOmitted` | `agent-timeline-compact.test.ts`、`wire-compat.test.ts`                                                                           |
| 历史字节预算         | `maxBytes` 按裁剪后的响应大小计算，能装入更多历史项；超大单条仍可推进 cursor                                                                                 | `timeline-projection.test.ts`、`wire-compat.test.ts`                                                                              |
| 完整 timeline 保留   | 历史响应裁剪不修改存储行；fork/checkpoint 读取完整 timeline                                                                                                  | `wire-compat.test.ts`                                                                                                             |
| 按需拉取详情         | `agent.timeline.get_item_detail.request` 按 epoch + cursor + 工具身份返回完整 projected entry；不推进分页 cursor                                             | `daemon-client.test.ts`、`wire-compat.test.ts`                                                                                    |
| 过期/错位 cursor     | epoch 不匹配、cursor 不存在或工具身份不匹配返回 stale，不返回错误 item                                                                                       | `wire-compat.test.ts`、`agent-timeline-item-detail.test.ts`                                                                       |
| 客户端合并           | 历史精简项保留 `detailOmitted`；全量更新覆盖精简详情；完整项不被后续精简重叠页降级                                                                           | `stream.test.ts`、`replica-cache/index.test.ts`                                                                                   |
| 展示与展开           | `detailOmitted` 仍可展开/打开详情；展开时显示 loading，成功后渲染完整详情，失败显示错误并允许重试                                                            | `tool-calls/presentation.test.ts`、`agent-timeline-item-detail.test.ts`、Playwright                                               |
| 设备端缓存           | 时间线副本只缓存精简项；完整详情进入独立有界 LRU，不重写时间线副本                                                                                           | `replica-cache/index.test.ts`、`agent-timeline-item-detail.test.ts`                                                               |
| 旧客户端兼容         | 未请求 summary 的旧客户端继续收到完整工具详情                                                                                                                | `wire-compat.test.ts`、`messages.timeline-paging.test.ts`                                                                         |

## 红证据

- 协议：`messages.timeline-paging.test.ts` 在加入 `toolDetailMode` 前，解析结果缺少该字段；新增的 item detail 请求/响应 schema 也不存在。
- Client：`daemon-client.test.ts` 的 summary 请求缺少 `toolDetailMode`；`getAgentTimelineItemDetail` 方法尚未实现。
- Server：`agent-timeline-compact.test.ts` 模块初始不存在；`timeline-projection.test.ts` 的 summary 页在预算下只选中 `[4]`，期望 `[1, 2, 3, 4]`；`wire-compat.test.ts` 初始未裁剪且缺少详情 RPC。
- App：`timeline-sync-plan.test.ts` 与 `use-load-older-agent-history.test.ts` 的请求都缺少 `toolDetailMode`；`stream.test.ts` 的 `detailOmitted` 为 `undefined`；`tool-calls/presentation.test.ts` 中精简 agent message 被合成为空正文详情；`agent-timeline-item-detail.test.ts` 模块初始不存在。

## 绿证据

- 协议：`npx vitest run src/messages.timeline-paging.test.ts --bail=1`，1 个文件、6 passed。
- Client：`npx vitest run src/daemon-client.test.ts --bail=1`，1 个文件、191 passed。
- Server：`npx vitest run src/server/agent/agent-timeline-compact.test.ts src/server/agent/timeline-projection.test.ts src/server/agent/agent-timeline-store.test.ts src/server/wire-compat.test.ts --bail=1`，4 个文件、55 passed。
- App：`npx vitest run src/timeline/timeline-sync-plan.test.ts src/hooks/use-load-older-agent-history.test.ts src/hooks/older-history-prefetch.test.ts src/agent-stream/history-start-pagination.test.ts src/types/stream.test.ts src/tool-calls/presentation.test.ts src/timeline/agent-timeline-item-detail.test.ts src/runtime/replica-cache/index.test.ts src/timeline/session-stream-reducers.test.ts src/agent-stream/presentation.test.ts --bail=1`，10 个文件、330 passed。
- 服务端响应体积：`wire-compat.test.ts` 中 64 KiB shell output 的 summary 响应小于 full 响应的 1/20。
- 真实浏览器 E2E：`npx playwright test --project=browser e2e/browser/agent-timeline-pagination.spec.ts -g "loads compact older tool details"`，1 passed（自包含 seed client，未修改 `mock-agent.ts`）。
  - 一次 80 个 16 KiB 工具输出的 older page，原始工具输出合计 1,310,720 bytes；实际 `before` 响应小于其 1/4（< 327,680 bytes）。
  - 该页所有 `before` 请求均携带 `toolDetailMode: "summary"`；响应中 compact tool call > 0，full tool call = 0。
  - 展开前 item detail 请求数为 0；展开后为 1，完整文件内容出现；收起再展开仍为 1，命中已解析详情缓存。
- 构建：`npm run build:server` 通过（protocol、client、relay、server、cli）。
- 类型检查：protocol、client、server、app 四个 workspace 的 `npm run typecheck` 均通过。
- Lint：变更的 TS/TSX 文件 `npm run lint -- <files>` 0 warnings、0 errors。
- 格式：变更文件已通过 `npm run format:files -- <files>`。

## 变异敏感性

1. 服务端 `compactToolDetail` 的 shell 分支直接返回完整 detail：`agent-timeline-compact.test.ts` 失败，实际仍含 `output` 且缺少 `detailOmitted`；恢复后通过。
2. 服务端 `handleFetchAgentTimelineRequest` 忽略 `toolDetailMode`：`wire-compat.test.ts` 失败，summary 页只剩 `assistant_message` 而非 3 条；恢复后通过。
3. App `loadOlderAgentHistory` 不透传 `toolDetailMode`：`use-load-older-agent-history.test.ts` 失败，请求缺少字段；恢复后通过。
4. App 合并精简历史重叠项时覆盖完整详情：`stream.test.ts` 失败，`detailOmitted` 变为 `true`；恢复后通过。
5. App 详情缓存移除 in-flight 去重：`agent-timeline-item-detail.test.ts` 失败，并发请求数 2 而非 1；恢复后通过。

## 未验证 / 既有基线失败

- 未做 Android 真机 trace，因此按约定没有实施增量 presentation、分段缓存、`latestTasksFromStream` 增量计算等渲染微优化。
- 未重建 Android APK；App 变更需要重新打包安装后才能真机验证。daemon dist 已构建，但未重启正在运行的主 daemon，重启后才会向客户端宣告新能力。
- E2E 既有 `seedMockAgentWorkspace` 路径未传 `clientName`，仍受“请联系管理员分配角色”基线问题影响；新增 compact tool E2E 使用独立的 `seedWorkspace({ clientName: "E2E Seed" })` 自包含注入角色名，不修改 `mock-agent.ts`，可独立通过。
- `read.content`、`write.content`、`edit`、`search`、`fetch`、`sub_agent.log`、`unknown.input` 等字段在 daemon 存储侧并非全部统一限量；本次按“daemon 保留完整 timeline”要求不截断，详情 RPC 返回完整条目。超大单条仍受既有 WebSocket/relay 帧限制约束。
- 按仓库规则未运行全量测试套件；以上为定向回归、类型检查、构建、Lint 与真实浏览器 E2E 证据。
