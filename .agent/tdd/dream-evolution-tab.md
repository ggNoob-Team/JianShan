# 筑梦进化图 Agent Tab TDD 证据

## 行为矩阵

| 场景                  | 期望行为                                                                         | 覆盖                                                  |
| --------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 筑梦工作区 agent tab  | 右键菜单出现“进化图”，选择后打开绑定该 agent 会话的新 tab。                      | `workspace-tab-menu.test.ts`、浏览器验收              |
| 普通工作区或旧 daemon | 不出现入口；daemon 未声明 `dreamEvolution` 时不发送新 RPC。                      | `workspace-tab-menu.test.ts`、feature gate、typecheck |
| 协议边界              | `page` 小于 0、`pageSize` 大于 200 被拒绝；请求/响应进入 session union。         | `messages.dream-evolution.test.ts`                    |
| 会话到任务映射        | 先匹配 `run.agent_id`、`judge_agent_id`，再回退到 workspace branch 中的任务 ID。 | `evolution.test.ts`                                   |
| 无关联任务            | 返回可展示错误，不伪造空任务。                                                   | `evolution.test.ts`                                   |
| MCP 结果格式          | 同时接受 `structuredContent` 和 text JSON；无论成功失败都关闭 MCP 连接。         | `evolution.test.ts`                                   |
| 图布局                | 节点按轮次排列，多方向分 lane，上下文节点弱化，过滤只 dim 不删除。               | `model.test.ts`                                       |
| 节点详情              | 点击图中节点后详情显示对应轮次、Judge 判断、目标差距、证据和事件。               | 浏览器验收                                            |
| 大任务浏览            | 分页访问全部节点；heartbeat 开关重新分页。                                       | 浏览器验收                                            |
| 缩放与复位            | Ctrl/捏合缩放和复位可用；选中节点不触发缩放。                                    | 浏览器验收、`zoomable-viewport` 回归                  |
| 响应式                | 1440、1024、390 视口均无页面横向溢出，窄屏切换为上下布局并精简分页控件。         | 浏览器验收                                            |

## 红证据

- `npx vitest run packages/protocol/src/messages.dream-evolution.test.ts --bail=1` 初始失败：`Cannot find module './dream-evolution.js'`。
- `npx vitest run packages/server/src/server/dream/evolution.test.ts --bail=1` 初始失败：`Cannot find module './evolution.js'`。
- `npx vitest run packages/app/src/workspace-tabs/identity.test.ts --bail=1` 初始失败：新 target 归一化返回 `null`。
- `npx vitest run packages/app/src/screens/workspace/workspace-tab-menu.test.ts --bail=1` 初始失败：`Evolution menu entry missing`。
- `npx vitest run packages/app/src/dream-evolution/model.test.ts --bail=1` 初始失败：`Cannot find module './model'`。
- 浏览器迭代中先发现 SVG 节点在超大横向画布中缩得不可读，随后改为分行网格并设置可读初始缩放；又发现 pointer capture 吞掉节点点击，改为移动后再 capture，并用图形上方的透明 Pressable 命中层保证点击、键盘焦点与移动端触摸都可选中节点。

## 绿证据

- `npx vitest run packages/protocol/src/messages.dream-evolution.test.ts packages/server/src/server/dream/evolution.test.ts --bail=1` -> 11 passed。
- `npx vitest run packages/app/src/dream-evolution/model.test.ts packages/app/src/screens/workspace/workspace-tab-menu.test.ts packages/app/src/workspace-tabs/identity.test.ts packages/app/src/panels/panel-manifest.test.ts packages/app/src/i18n/resources.test.ts packages/app/src/i18n/locales.test.ts --bail=1` -> 94 passed。
- `npx vitest run packages/server/src/server/websocket-server.relay-reconnect.test.ts -t "advertises current features" --bail=1` -> 1 passed。
- `npm run typecheck --workspace=@getpaseo/protocol`、`npm run typecheck --workspace=@getpaseo/client`、`npm run typecheck --workspace=@getpaseo/server`、`npm run typecheck --workspace=@getpaseo/app` -> 全部通过。
- `npm run build --workspace=@getpaseo/server` -> 通过。
- `npm run lint -- <changed ts/tsx files>` -> 0 warnings, 0 errors。
- `npm run format` -> 通过。

## 变异敏感性

- 删除 `pageSize` 上限：`messages.dream-evolution.test.ts` 失败；恢复后通过。
- 禁用 judge agent 匹配：`evolution.test.ts` 失败；恢复后通过。
- 把菜单回调参数改成错误 agent id：`workspace-tab-menu.test.ts` 失败；恢复后通过。
- 强制所有决策 tone 为 `muted`：`model.test.ts` 失败；恢复后通过。

## 浏览器验收

环境：

- 独立 dev daemon：`127.0.0.1:6773`，`PASEO_HOME=/tmp/paseo-dream-evolution-test-home`，从生产元数据只读复制。
- myAgents MCP 使用源仓库当前版本：通过 `PASEO_MYAGENTS_MCP_COMMAND`、`PASEO_MYAGENTS_MCP_ARGS`、`PASEO_MYAGENTS_MCP_CWD`、`PASEO_MYAGENTS_MCP_ENV` 指定。
- Expo web：`http://localhost:8085`，Playwright headless Chromium。

已验证：

- 在 `dream/dream-20261126082740-c11948e4` 工作区右键 worker agent tab，菜单出现 `Evolution graph`。
- 点击后新 tab 加载真实 QTM 筑梦任务，初始分页显示 `123–146 of 146`。
- 点击图中 `#880` 节点后详情切换为 `Round 880`。
- 点击 `Older` 后分页从最新一页移动到 `97–120` 区间。
- 打开 `Show heartbeats` 后分页从 `123–146 of 146` 变为 `146–169 of 169`。
- Ctrl+wheel 将 scale 从 `2.6` 放大到 `3.25`，Reset view 恢复到 `2.6`。
- 1440、1024、390 三档视口下 `document.documentElement.scrollWidth === innerWidth`，无页面横向溢出。
- 截图：`/tmp/dream-evolution-panel-v7.png`、`/tmp/dream-evolution-overlay-click.png`、`/tmp/dream-evolution-390-final2.png`。

## 限制

- 当前机器安装的 `myagents-mcp` release 较旧，未暴露 `dream_evolution`；验收显式使用 myAgents 源仓库 MCP。部署时需要先发布/更新同一 MCP 工具，或配置 `PASEO_MYAGENTS_MCP_*` 指向包含该工具的运行环境。
- 未运行全仓测试套件和全仓覆盖率门槛；仓库规则明确禁止本地全量测试，已用定向测试、真实浏览器验收、类型检查、lint 和 server build 代替。
