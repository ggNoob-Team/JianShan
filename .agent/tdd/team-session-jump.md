# 团队会话跳转

## 行为矩阵

- 团队页“会话”饼图的可点击图例行显示跳转入口。
- 合并多 Host 数据后，图例 key 为 `serverId:agentId`；点击时按第一个分隔符解析 Host 和 Agent。
- 点击后调用现有 `navigateToAgent`，由它解析 workspace 并跳转到对应 Agent 会话。
- 普通项目、时间构成、账户图例保持不可点击。
- 解析非法 key（无分隔符或缺少 Host/Agent）时不跳转。
- 桌面、移动端和鸿蒙共用同一 PressHighlight 交互。

## 红测

`packages/app/src/screens/team-pie-chart.test.tsx`：

- 会话图例行存在 `team-pie-row-*`，带“打开会话”无障碍标签，点击触发回调。

`packages/app/src/screens/team-screen-model.test.ts`：

- `serverId:agentId` 解析为跳转目标，非法 key 返回 `null`。

实现前运行：

```text
cd packages/app
npx vitest run src/screens/team-screen-model.test.ts src/screens/team-pie-chart.test.tsx --bail=1
```

结果：缺少 `parseTeamSessionKey`，且图例行没有点击测试 ID。

## 实现

- `parseTeamSessionKey` 解析合并团队数据中的 Host/Agent key。
- `TeamPieChart` 增加可选 `onRowPress`；只有传入该回调时图例才渲染为按钮，并显示右侧跳转箭头。
- 团队页只把 `onRowPress` 传给“会话”图；点击后调用 `navigateToAgent({ serverId, agentId })`。
- 其他饼图不传回调，保持原展示行为。

## 绿测

```text
cd packages/app
npx vitest run src/screens/team-screen-model.test.ts src/screens/team-pie-chart.test.tsx --bail=1
```

结果：15 tests passed。

## 变异敏感性

临时让 `parseTeamSessionKey` 对所有输入返回 `null`，对应模型测试失败；恢复后通过。图例点击测试在实现前因缺少可点击行失败。

## 验证

- `npm run typecheck --workspace=@getpaseo/app`：通过。
- `npm run lint -- <changed files>`：0 warnings / 0 errors。
- `npm run format:check`：通过。
