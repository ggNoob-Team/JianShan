# 历史消息分页加载优化 TDD 证据

## 结论

根因不在 daemon 取数，而在客户端分页策略：每页固定 40 个原始 projected item，折叠后只剩少量展示行；一次上滚会在同一 loading 操作里自动串行拉多页，并把每页分别写入 store、触发渲染。修复为：

- 一次用户手势最多拉取一个有界的远端批次；触底结算后如果视口仍停在历史起点，则锁存到下一次用户手势。
- 新 daemon 使用 `160` 条 / `512 KiB` 双预算分页；老 daemon 保持 `40` 条、无 `maxBytes` 的旧协议。
- 距离历史起点 1.5 个视口内、且确有向上用户输入时，后台预取一页到单页缓冲；只有用户触发的加载且 cursor 仍匹配时才应用，过期或失败静默回退。
- 本地历史窗口可在同一手势内多次展开；远端批次应用后只展开该批次，不再自动拉下一批。
- 预取页延后应用时，规范用户消息按 `timelineCursor` 定位，避免被已经 flush 到 tail 的回复行挤到回合末尾后在折叠视图中消失。

## 行为矩阵

| 场景                             | 期望行为                                                                     | 覆盖                                                                                              |
| -------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 单次手势到达历史起点             | 只发起一个有界远端批次，不自动串页                                           | `history-start-pagination.test.ts`、`strategy-web.test.tsx`、`agent-timeline-pagination.spec.ts`  |
| 批次应用后仍在历史起点           | 锁存并隐藏 spinner；下一次用户手势才继续                                     | `history-start-pagination.test.ts`、`agent-timeline-pagination.spec.ts`                           |
| 本地窗口尚未展开                 | 本地展开不消耗远端次数，同一手势可继续拉一个远端批次                         | `history-start-pagination.test.ts`、`agent-timeline-pagination.spec.ts`                           |
| 远端批次已应用但本地窗口隐藏新页 | 自动展开该批次；展开完仍停在起点则锁存，不再拉第二批                         | `history-start-pagination.test.ts`、`agent-timeline-pagination.spec.ts`                           |
| 新 daemon 分页预算               | 请求 `limit=160`、`maxBytes=524288`；同时不超过条数和字节预算，超大单条除外  | `use-load-older-agent-history.test.ts`、`timeline-sync-plan.test.ts`、`wire-compat.test.ts`       |
| 老 daemon 兼容                   | 不发 `maxBytes`，保持 `limit=40`；旧请求仍能解析                             | `use-load-older-agent-history.test.ts`、`wire-compat.test.ts`、`messages.timeline-paging.test.ts` |
| 服务端字节预算                   | 同时受条数和估算字节约束；超大单条仍返回一条以便游标前进；遍历完整且不漏不重 | `timeline-projection.test.ts`、`agent-timeline-store.test.ts`                                     |
| 接近历史起点预取                 | 仅在 96px 加载阈值之外、1.5 个视口之内且用户向上滚动时启动                   | `history-start-pagination.test.ts`、`strategy-web.test.tsx`                                       |
| 预取消费与失效                   | 只接受相邻 cursor/epoch；过期、reset、stale、错误、apply 失败均回退正常请求  | `older-history-prefetch.test.ts`、`use-load-older-agent-history.test.ts`                          |
| 预取页延迟应用                   | 不提前改 store/显示 spinner；应用前再次校验当前 timeline cursor              | `older-history-prefetch.ts`、`use-load-older-agent-history.ts`                                    |
| 直播行与历史页合并               | 延迟 flush 的规范用户消息保持在自身回复之前，不因游标定位被移到回复之后      | `stream.test.ts`、`session-stream-reducers.test.ts`、`agent-timeline-pagination.spec.ts`          |

## 红证据

- `history-start-pagination.test.ts`：新增预取窗口测试时 `shouldPrefetchOlderHistory is not a function`。
- `use-load-older-agent-history.test.ts`：预取页 `apply` 返回失败时未回退正常请求，`client.calls` 期望 1、实际 0。
- `strategy-web.test.tsx`：进入预取窗口后 `onPrefetchOlderHistory` 期望 1 次、实际 0 次。
- `stream.test.ts`：规范用户消息被移到回复之后，实际 `['assistant_message','user_message']`，期望 `['user_message','assistant_message']`。
- 服务端 `timeline-projection.test.ts` 与 `agent-timeline-store.test.ts` 在加入预算前缺少 `maxBytes` 行为，加入后覆盖分页前进、超大单条和双预算边界。
- 真实无头浏览器修复前基准：一次上滚自动串行 11 页 / 440 条原始项、约 1012ms、约 1.5MB，只增加 3 个展示行；daemon 单页 RTT 为 `0–12ms`。

## 绿证据

- App 目标单测：`npx vitest run src/agent-stream/history-start-pagination.test.ts src/agent-stream/strategy-web.test.tsx src/hooks/older-history-prefetch.test.ts src/hooks/use-load-older-agent-history.test.ts src/timeline/timeline-sync-plan.test.ts src/types/stream.test.ts src/agent-stream/presentation.test.ts src/agent-stream/use-stream-history-window.test.tsx src/timeline/session-stream-reducers.test.ts --bail=1`：9 个文件、282 passed。
- Server：`npx vitest run src/server/wire-compat.test.ts src/server/agent/timeline-projection.test.ts src/server/agent/agent-timeline-store.test.ts --bail=1`：3 个文件、43 passed。
- Client：`npx vitest run src/daemon-client.test.ts -t "maxBytes" --bail=1`：1 passed。
- Protocol：`npx vitest run src/messages.timeline-paging.test.ts --bail=1`：2 passed。
- 构建：`npm run build:server` 通过（含 protocol、client、relay、server、cli 构建）。
- 类型检查：protocol、client、server、app 四个 workspace 的 `typecheck` 均通过。
- Lint：变更的 TS/TSX 文件 `oxlint` 0 warnings、0 errors；`npm run format` 完成。
- Playwright 真实浏览器：`agent-timeline-pagination.spec.ts` 11/11 passed。覆盖一次手势一批、下一次手势继续、历史起点 gutter/位置稳定、真实直播行与 hydrated 历史合并、最终页锚点保持。
- Playwright 真实浏览器：`chat-outline.spec.ts` 中依赖新分页预算的两个虚拟化历史用例复跑 2/2 passed。
- 旧 daemon 兼容请求在 trace 中验证：所有 `before` 请求均为 `limit=40` 且无 `maxBytes`。

说明：当前主干 E2E 的 `seed-client.ts` 未提供默认 `clientName`，会被既有角色校验拒绝；上述 Playwright 运行只在测试时临时补了 `E2E Seed` 角色名，运行后已还原该文件，不进入本次改动。

## 变异敏感性

1. 服务端忽略 `maxBytes`（`byteLimit = null`）：`timeline-projection.test.ts` 失败，期望分页数 `>1`、实际 1；恢复后 23 passed。
2. 客户端忽略 feature gate（无条件返回大预算）：`use-load-older-agent-history.test.ts` 失败，期望 `null`、实际 `{ limit: 160, maxBytes: 524288 }`；恢复后通过。
3. 预取器不校验 epoch/endCursor（仅检查 `error`）：`older-history-prefetch.test.ts` 失败，过期 epoch 被误判为可用；恢复后通过。
4. 分页结算忽略本地窗口：`settleHistoryStartPagination` 忽略 `hasLocalOlderHistory` 后，`reveal.shouldLoad` 期望 `true`、实际 `false`；取消“远端批次后锁存”后，期望 `latched`、实际继续 `loading/shouldLoad:true`；恢复后通过。
5. 规范用户消息插入退化为原地或直接移到末尾：`stream.test.ts` / `session-stream-reducers.test.ts` 分别出现顺序失败（`assistant,user` 或 `assistant,user,tool` 与期望顺序不符）；恢复按 `timelineCursor` 夹取插入位置后通过。

## 未验证 / 既有基线失败

- `chat-outline.spec.ts`：15 passed，2 个 timeline plugin 用例失败；在隔离运行中不涉及历史分页也会失败。原因是既有 `groupCompletedTurns` 不把插件替换后的 user prompt 视为 turn boundary，与本改动无关。
- `owned-subscriptions-old-daemon.spec.ts`：三次旧 daemon `before` 请求的 `limit=40 / 无 maxBytes` 已从 trace 确认；其后的 DOM 文本断言受既有 mid-turn 折叠行为影响失败（`presentation.ts` 历史提交 `18d287248`），与本改动无关。
- 未在 iOS/Android 真机上做手势性能实测；响应式策略与 native 触发路径由共享状态机和类型检查覆盖。
