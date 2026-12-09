# 筑梦进化图 Agent Tab TDD 证据

## 行为矩阵

| 场景                   | 期望行为                                                                                                  | 覆盖                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 筑梦工作区 agent tab   | 右键菜单出现“进化图”，选择后打开绑定该 agent 会话的新 tab。                                               | `workspace-tab-menu.test.ts`、浏览器验收                               |
| 普通工作区或旧 daemon  | 不出现入口；daemon 未声明 `dreamEvolution` 时不发送新 RPC。                                               | `workspace-tab-menu.test.ts`、feature gate、typecheck                  |
| 协议边界               | `page` 小于 0、`pageSize` 大于 200 被拒绝；请求/响应进入 session union。                                  | `messages.dream-evolution.test.ts`                                     |
| 会话到任务映射         | 优先从 workspace branch 取任务 ID；取不到时匹配 `run.agent_id`、`judge_agent_id`。                        | `evolution.test.ts`                                                    |
| MCP 工具缺失或状态陈旧 | MCP 报错时回退到 myAgents HTTP evolution API，避免显示“未知工具动作”。                                    | `evolution.test.ts`、真实 myAgents 集成验证                            |
| 无关联任务             | 返回可展示错误，不伪造空任务。                                                                            | `evolution.test.ts`                                                    |
| MCP 结果格式           | 同时接受 `structuredContent` 和 text JSON；无论成功失败都关闭 MCP 连接。                                  | `evolution.test.ts`                                                    |
| 图布局                 | 节点按轮次排列，多方向分 lane，上下文节点弱化，过滤只 dim 不删除。                                        | `model.test.ts`                                                        |
| 节点详情               | 点击图中节点后详情显示对应轮次、Judge 判断、目标差距、证据和事件。                                        | 浏览器验收                                                             |
| 方向重启               | 选择任一方向节点并输入新方向后，复用当前 Agent 和对话历史从该检查点重启。                                 | `evolution.test.ts`、`messages.dream-evolution.test.ts`、myAgents 测试 |
| 重启失败反馈           | 缺少方向、任务终态或 MCP 失败时，按钮不重复提交，弹窗内显示错误。                                         | 面板交互验收、`dream_tools` 测试                                       |
| 方向分支数据           | 使用 `dream_direction_evolution`，方向节点包含可展开的 `progress_nodes`。                                 | `evolution.test.ts`、`messages.dream-evolution.test.ts`                |
| 方向图布局             | 根方向在底部，后续方向向上排列；首屏折叠并按视口适配全部方向节点。                                        | `direction-model.test.ts`、浏览器验收                                  |
| 方向节点展开           | 展开方向后显示最近 2 个具体轮次，纵向排列；更早轮次留在详情中，不横向撑爆画布。                           | `direction-model.test.ts`、面板交互验收                                |
| 展开轮次连线           | 方向节点只连到倒数第二轮，再由倒数第二轮连到最后一轮，不向两张轮次卡分别分叉。                            | `direction-model.test.ts`、浏览器截图验证                              |
| 轮次详情折叠           | 方向进展中每轮始终显示摘要；其余字段默认收起，展开后只显示该轮完整详情与证据。                            | `direction-progress-row.test.tsx`、浏览器验收                          |
| 左右展开方向           | 左侧兄弟分支的轮次向左展开，右侧兄弟分支的轮次向右展开；超过三个分支时左右平衡分配。                      | `direction-model.test.ts`                                              |
| 轮次卡片尺寸           | 展开的轮次卡固定为 240×88，不随轮次数量缩小。                                                             | `direction-model.test.ts`                                              |
| 兄弟分支排序           | active 分支稳定在最右；没有 active 时按创建时间把最新分支放在最右。                                       | `direction-model.test.ts`                                              |
| 展开轮次避让           | 每个展开分支按自身轮次宽度占位；三个方向同时展开时轮次卡片互不重叠。                                      | `direction-model.test.ts`                                              |
| 主干稳定               | 单节点深度展开大量轮次时，主方向节点保持同一条垂直主干，父子方向连线不产生大斜线。                        | `direction-model.test.ts`                                              |
| 自由平移               | 方向图可无边界拖动到任意位置，拖拽节点命中区不会误触发画布平移。                                          | `geometry.test.ts`、`ZoomableViewport.test`                            |
| 参考视觉               | 深色网格、中央轴线、固定卡片、状态色连线，以及六种方向状态的文字和符号。                                  | `direction-presentation.test.ts`、浏览器截图对比                       |
| 六种方向状态           | `active/supported/challenged/superseded/verified/rejected` 各有本地化标签、颜色和图标。                   | `direction-presentation.test.ts`、i18n、浏览器截图验证                 |
| 顶部方向重启入口       | 图头部显示方向重启按钮；选择任一方向后启用，点击打开统一弹窗输入新方向。                                  | 浏览器交互验收                                                         |
| 详情折叠               | 宽屏右侧详情中部有折叠箭头；收起后图谱扩展至全宽，再次点击恢复。                                          | 浏览器交互验收                                                         |
| 悬浮关联               | 悬浮节点或轮次时，只高亮当前节点、直接关联节点和连线，其余弱化。                                          | `direction-model.test.ts`、面板交互验收                                |
| 方向重启协议           | 新请求发送 `directionNodeId + direction`；Daemon 调 MCP `dream_fork` 的 `direction_node_id + direction`。 | `evolution.test.ts`、`session.test.ts`、`daemon-client.test.ts`        |
| 同 Agent 响应          | 新 MCP 返回 `agent_id + agent_reused`；Daemon 补齐旧协议字段，App 不打开新 Agent tab。                    | `evolution.test.ts`、protocol、浏览器验收                              |
| 重启能力门禁           | 新 daemon 声明 `dreamEvolutionForkDirectionRestart`；旧 fork 能力标记为 false。                           | feature test、typecheck                                                |
| 大方向图加载           | 自动拉取方向分页并合并节点/边，首屏适配全部方向；长分支只显示最近轮次和隐藏计数。                         | `direction-model.test.ts`、真实 PL 任务验证                            |
| 大任务浏览             | 分页访问全部节点；heartbeat 开关重新分页。                                                                | 浏览器验收                                                             |
| 缩放与边线             | 箭头和连接线依次经过原始图坐标、适配缩放和视口缩放，固定屏幕尺寸且不跑出卡片。                            | `direction-overlay.test.ts`、浏览器截图对比                            |
| 响应式                 | 1440、1024、390 视口均无页面横向溢出，窄屏切换为上下布局并精简分页控件。                                  | 浏览器验收                                                             |

## 红证据

- `npx vitest run packages/protocol/src/messages.dream-evolution.test.ts --bail=1` 初始失败：`Cannot find module './dream-evolution.js'`。
- `npx vitest run packages/server/src/server/dream/evolution.test.ts --bail=1` 初始失败：`Cannot find module './evolution.js'`。
- `npx vitest run packages/app/src/workspace-tabs/identity.test.ts --bail=1` 初始失败：新 target 归一化返回 `null`。
- `npx vitest run packages/app/src/screens/workspace/workspace-tab-menu.test.ts --bail=1` 初始失败：`Evolution menu entry missing`。
- `npx vitest run packages/app/src/dream-evolution/model.test.ts --bail=1` 初始失败：`Cannot find module './model'`。
- 节点分叉先新增 `DreamEvolutionService.fork` 测试，初始失败：`service.fork is not a function`。
- myAgents `dream_fork` 省略 `new_agent_id` 的测试初始失败：Schema 仍要求 `new_agent_id`，实现后通过。
- 方向分支数据先新增 `DreamEvolutionService.getDirection` 测试，初始失败：`service.getDirection is not a function`；实现后通过。
- 长方向展开先新增“最近 2 条 + 紧凑堆叠”测试，初始失败：实际返回 `round-1..round-61`，画布随轮次横向增长。
- 连线投影先新增非 1 适配比例测试，初始失败：图坐标 `(200,100)` 被投影到 `(500,350)`，正确应为 `(400,300)`。
- 活动路线显示先新增 `resolveDirectionDisplayVerdict` 测试，初始失败：helper 不存在；实现后 active route 为绿、非 active route 为红。
- 轮次详情先新增独立折叠测试，初始失败：组件模块不存在；扩展到“摘要常显、其他字段折叠”后，旧实现无法在收起态显示摘要，实现后通过。
- 新 MCP 契约先新增 `directionNodeId` 协议测试，初始失败：`Unrecognized key: directionNodeId`；实现后通过。
- 方向重启服务测试先调用 `directionNodeId + direction`，旧实现仍发送 `progress_id/node_id`，测试失败；改为发送 `direction_node_id + direction` 后通过。
- 六态显示先新增状态归一化测试，初始失败：`normalizeDirectionStatus is not a function`；实现后覆盖六个状态和未知值。
- 方向图先新增底部根节点和展开进度测试，布局模型未实现时失败；实现后通过。
- 分页合并和同级分支横向避让测试先新增；旧实现不能合并多页且分支会重叠，实现后通过。
- 修复“未知工具动作: dream_evolution”时先新增回退测试，`buildDreamEvolutionHttpUrl is not a function` 和 MCP stale fallback 测试失败；实现后通过。
- 浏览器迭代中先发现 SVG 节点在超大横向画布中缩得不可读，随后改为分行网格并设置可读初始缩放；又发现 pointer capture 吞掉节点点击，改为移动后再 capture，并用图形上方的透明 Pressable 命中层保证点击、键盘焦点与移动端触摸都可选中节点。
- 最新 MCP 适配先新增 legacy `node_id` 测试，初始失败：`direction.trim()` 读取 undefined；session 测试同时暴露旧请求被错误补了空 `direction`。
- 方向锚点测试先构造 `source_record_ids`/`fork_origin_progress_id` 可 fork、但 `progress_nodes` 不可 fork 的场景，旧实现会错误选中来源记录。
- 兄弟分支排序先新增 active 分支和最新 fork 的横坐标断言；旧实现按 `first_round` 排序，active branch 初始失败为 `44 > 366` 不成立。
- 展开避让先新增左侧方向展开后的右侧兄弟断言；旧布局右侧节点 x 为 `366`，小于展开轮次末端 `580`，测试失败。
- 左右展开先新增 expansionSide 和进度横坐标断言；旧实现没有 expansionSide，初始失败为 `undefined`。

## 绿证据

- `npx vitest run packages/server/src/server/dream/evolution.test.ts --bail=1` -> 10 passed。
- 节点分叉相关定向测试：`evolution.test.ts` -> 11 passed；protocol -> 6 passed；i18n resources -> 40 passed；myAgents dream tools/fork -> 38 passed。
- 方向分支定向测试：`evolution.test.ts` -> 12 passed；protocol -> 7 passed；`direction-model.test.ts` + i18n -> 42 passed；session direction/fork -> 2 passed。
- Review 补充：方向模型 4 passed；分页合并去重、同级方向分支横向避让和全部方向预览验证通过。
- `npx vitest run <8 个进化图相关测试文件> --bail=1` -> 109 passed。
- 使用构建后的 `packages/server/dist/server/server/dream/evolution.js` 直接调用真实 `myagents-mcp`：MCP state 不包含目标任务时自动回退 HTTP，成功返回 `DREAM-20261126082740-c11948e4` 和 157 个节点。
- `npx vitest run packages/server/src/server/websocket-server.relay-reconnect.test.ts -t "advertises current features" --bail=1` -> 1 passed。
- `npm run typecheck --workspace=@getpaseo/protocol`、`npm run typecheck --workspace=@getpaseo/client`、`npm run typecheck --workspace=@getpaseo/server`、`npm run typecheck --workspace=@getpaseo/app` -> 全部通过。
- `npm run build --workspace=@getpaseo/server` -> 通过。
- `npm run lint -- <changed ts/tsx files>` -> 0 warnings, 0 errors。
- `npm run format` -> 通过。
- 最新 MCP fork 适配：`messages.dream-evolution.test.ts` 9 passed；`evolution.test.ts` 13 passed；session 定向测试 3 passed；`daemon-client.test.ts` 新增请求形状测试 1 passed；`resources.test.ts` 40 passed；`direction-model.test.ts` 4 passed。
- `npm run typecheck --workspace=@getpaseo/protocol`、client、server、app -> 全部通过。
- `npm run lint -- <本改动文件>` -> 0 warnings, 0 errors。
- 兄弟分支排序：`direction-model.test.ts` 6 passed；`direction-model.test.ts + resources.test.ts` 46 passed。
- 展开轮次避让：`direction-model.test.ts` 8 passed；三个方向同时展开的 6 个轮次区间无重叠。
- 左右展开、无限缩放和固定边线：`direction-model.test.ts` 12 passed、`direction-overlay.test.ts` 2 passed、`geometry.test.ts` 与 i18n 合计 49 passed；当前四文件联合 63 passed。
- 参考视觉与自由平移：`geometry.test.ts`、`direction-model.test.ts`、`direction-presentation.test.ts`、`direction-overlay.test.ts`、i18n 联合 69 passed；`npm run build:web --workspace=@getpaseo/app` 通过。
- 紧凑方向展开与投影修复：`model.test.ts`、`direction-model.test.ts`、`direction-overlay.test.ts`、`direction-presentation.test.ts`、`geometry.test.ts`、`resources.test.ts` 共 76 passed。
- 活动路线、分叉入口、详情折叠和展开轮次链：相关定向测试 63 passed；`npm run typecheck --workspace=@getpaseo/app`、目标 Lint 通过。
- 轮次详情折叠：进化图相关 5 个定向测试文件联合 65 passed；覆盖摘要常显、其余字段默认收起、单轮独立展开和空证据状态。
- 最新 MCP 重启契约：protocol 11 passed；server evolution 13 passed；session 定向 2 passed；client 请求形状 1 passed；feature 声明 1 passed。
- 方向六态：App 相关 5 个定向测试文件联合 64 passed；包含六态识别、i18n、轮次详情和图模型回归。
- `npm run typecheck --workspace=@getpaseo/app`、目标 Lint、格式检查和 `npm run build:web --workspace=@getpaseo/app` 全部通过。

## 变异敏感性

- 删除 `pageSize` 上限：`messages.dream-evolution.test.ts` 失败；恢复后通过。
- 禁用 judge agent 匹配：`evolution.test.ts` 失败；恢复后通过。
- 把菜单回调参数改成错误 agent id：`workspace-tab-menu.test.ts` 失败；恢复后通过。
- 强制所有决策 tone 为 `muted`：`model.test.ts` 失败；恢复后通过。
- 删除 MCP 失败后的 HTTP fallback：`evolution.test.ts` 失败；恢复后通过。
- 删除 `DreamEvolutionService.fork` 的 MCP 调用参数：新增 fork 测试失败；恢复后通过。
- 将方向图根节点移到顶部：`direction-model.test.ts` 的底部根节点断言失败；恢复后通过。
- 去掉分页合并：分页合并测试失败；去掉同级分支横向间距：同级分支不重叠断言失败；恢复后通过。
- 将方向 fork 候选改回 `source_record_ids`：`evolution.test.ts` 的 progress 锚点断言失败；恢复为 `progress_nodes` 后通过。
- 旧 daemon 分支若补发空 `direction`：`session.test.ts` 的 legacy 请求断言失败；恢复条件展开后通过。
- 删除兄弟分支的 active 排序：`direction-model.test.ts` 的 active-right 断言失败；恢复后通过。
- 将展开分支的 progress 占位宽度改为 0：`direction-model.test.ts` 的展开避让断言失败；恢复后通过。
- 关闭 `freePan` 的无边界分支：`geometry.test.ts` 的自由平移断言失败；恢复后通过。
- 把人工分叉 verdict 改为 neutral：`direction-presentation.test.ts` 的绿勾/红叉逻辑失败；恢复后通过。
- 去掉悬浮关联邻居：`direction-model.test.ts` 的焦点关联断言失败；恢复后通过。
- 让单节点深度按展开宽度重新居中：`direction-model.test.ts` 的主干对齐断言失败；恢复后通过。
- 强制所有兄弟分支向右展开：`direction-model.test.ts` 的左右展开断言失败；恢复后通过。
- 把展开轮次从“最近 2 条”改回全部 61 条：`direction-model.test.ts` 的紧凑画布断言失败；恢复后通过。
- 让边线投影忽略 `fittedContent/contentSize` 比例：`direction-overlay.test.ts` 的非 1 适配比例断言失败；恢复后通过。
- 将最近两轮改回“方向节点分别直连”：`direction-model.test.ts` 的轮次链断言失败；恢复为“方向 → 倒数第二轮 → 最后一轮”后通过。
- 将每轮详情默认改为展开：`direction-progress-row.test.tsx` 的默认收起断言失败；恢复为默认收起后通过。
- 从状态集合删除 `verified`：`direction-presentation.test.ts` 的六态断言失败；恢复后通过。
- 将 MCP 参数从 `direction_node_id` 改回 `node_id`：`evolution.test.ts` 的最新重启契约断言失败；恢复后通过。

## 浏览器验收

环境：

- 独立验证 daemon：`127.0.0.1:6773`，`PASEO_HOME=/tmp/paseo-pl-evolution-validation-txlTDY`，只复制 PL 工作区与 Agent 元数据。
- MCP 直接使用 `/home/workspace/code/myAgents` 源码和其中的真实 `state/control/dream`。
- Expo web：`http://localhost:8085`，Playwright headless Chromium。
- 任务：`DREAM-20261204083007-60d0a22a`，工作区 `wks_5cba3b06d2c59b41`，真实 `/data/code/pl` 方向分支。

已验证：

- 在 `dream/dream-20261126082740-c11948e4` 工作区右键 worker agent tab，菜单出现 `Evolution graph`。
- 点击后新 tab 加载真实 QTM 筑梦任务，初始分页显示 `123–146 of 146`。
- 点击图中 `#880` 节点后详情切换为 `Round 880`。
- 点击 `Older` 后分页从最新一页移动到 `97–120` 区间。
- 打开 `Show heartbeats` 后分页从 `123–146 of 146` 变为 `146–169 of 169`。
- Ctrl+wheel 将 scale 从 `2.6` 放大到 `3.25`，Reset view 恢复到 `2.6`。
- 1440、1024、390 三档视口下 `document.documentElement.scrollWidth === innerWidth`，无页面横向溢出。
- 截图：`/tmp/dream-evolution-panel-v7.png`、`/tmp/dream-evolution-overlay-click.png`、`/tmp/dream-evolution-390-final2.png`。
- 最新 PL 真数据验证：右上角显示 `7 个方向 / running`；全部展开后每个方向最多显示最近 2 轮，长分支显示“另有 N 轮较早进展”。
- 最新视觉截图：`/tmp/pl-evolution-collapsed-final.png`、`/tmp/pl-evolution-expanded-final.png`、`/tmp/pl-evolution-page-final.png`。
- 参考样张截图 `/tmp/reference-tree-card.png` 与当前展开态并排对比：`/tmp/pl-evolution-comparison-final.png`。
- 390×960 视口：`scrollWidth === innerWidth === 390`；截图 `/tmp/pl-evolution-mobile-collapsed.png`、`/tmp/pl-evolution-mobile-expanded.png`。
- 最新真实浏览器验收：活动路线 3 个绿/青节点、4 个棕橙失败节点；选择“方向 3”后顶部分叉按钮启用，弹窗输入和提交按钮状态正常；收起详情后图谱宽度从 1116 增至 1494。
- 最新截图：`/tmp/dream-evolution-route-colors-final.png`、`/tmp/dream-evolution-pending-selected-final.png`、`/tmp/dream-evolution-fork-modal-final.png`、`/tmp/dream-evolution-detail-collapsed-final.png`。
- 参考对照：`/tmp/dream-evolution-comparison-final.png`；移动端：`/tmp/dream-evolution-mobile-final.png`，390px 无横向溢出。
- 展开“人工分叉”后确认轮次链为“方向节点 → Round 177 → Round 178”；箭头先进入倒数第二轮，再从倒数第二轮外侧弯到最后一轮，未再直连两张卡。
- 轮次连线截图：`/tmp/dream-evolution-progress-chain.png`。
- 真实 PL 方向详情显示 145 个轮次；初始展开内容数为 0，展开“第 20 轮”后展开内容数为 1，其他轮次保持收起。
- 收起态确认每轮摘要可见；展开“第 20 轮”后确认显示 `continue`/`executor`、目标差距、下一步、阻塞原因、发生时间和证据。
- 中文对照截图：`/tmp/dream-evolution-round-summary-collapsed-zh.png`、`/tmp/dream-evolution-round-summary-expanded-zh.png`。
- 390×960 中文界面收起态显示摘要，展开“第 20 轮”后 `scrollWidth === innerWidth === 390`；截图 `/tmp/dream-evolution-round-summary-mobile-collapsed.png`、`/tmp/dream-evolution-round-summary-mobile-expanded.png`。
- 使用最新 myAgents MCP 只读校验：`dream_fork` Schema 只接受 `task_id + direction_node_id + direction`，真实任务返回 8 个方向节点，其中 7 个 `superseded`、1 个 `challenged`。
- 真实图图例同时显示“进行中 / 有证据 / 待确认 / 已切换 / 已验证 / 已拒绝”；灰色“已切换”卡片不再显示为失败红色，连边为中性色。
- 顶部按钮显示“重启方向”；弹窗要求输入新方向，并明确“复用当前 Agent 和完整对话历史”，不再创建新 Agent。
- 最新截图：`/tmp/dream-evolution-six-statuses-zh.png`、`/tmp/dream-evolution-restart-direction-modal-zh-final.png`。
- 390×960 视口无横向溢出，截图 `/tmp/dream-evolution-six-statuses-mobile.png`。

## 限制

- 当前机器安装的 `myagents-mcp` release 的 state 目录不含该 PL 任务，因此本次验证 daemon 显式使用 myAgents 源码 MCP。
- 参考 HTML 是独立设计样张，节点类型和文案不同；本次按深色网格、中央轴线、固定尺寸圆角卡片、左右分支、连线颜色和图例结构做视觉对齐，不宣称像素级一致。
- 未运行全仓测试套件和全仓覆盖率门槛；仓库规则明确禁止本地全量测试，已用定向测试、真实浏览器验收、类型检查、lint 和 server build 代替。
