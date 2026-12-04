# 设置页项目拖动排序与移出

## 行为矩阵

- 设置 > Host > 项目列表支持拖动手柄排序，顺序写回 `sidebar-order-store.projectOrder`。
- 原有上移/下移按钮继续可用，拖动和按钮使用同一份顺序。
- 拖动结束后 Workspaces 项目分组和 Host 分组使用新顺序。
- 每个项目行提供移出按钮，点击后进入确认流程，不触发行导航。
- 移出操作复用 `project-remove` 的 Host 能力检查、断开检查和移除策略。
- 单项目列表不显示拖动柄；移除按钮始终可用。
- 桌面、移动端和鸿蒙共用 `DraggableList`、RN `Button` 和本地顺序存储。

## 红测

`packages/app/src/screens/projects-screen.test.tsx` 新增：

- 拖拽结束后的项目顺序和共享 `projectOrder`。
- 项目行存在移出按钮并触发移除策略。

实现前运行：

```text
cd packages/app
npx vitest run src/screens/projects-screen.test.tsx --bail=1
```

结果：项目仍按输入顺序渲染，且没有拖动入口和移出按钮。

## 实现

- 项目列表通过 `DraggableList` 渲染；Web 使用拖动柄的 dnd-kit 事件，原生使用 `drag()` 长按入口。
- 排序结果经 `hasVisibleOrderChanged` 和 `mergeWithRemainder` 写回 `setProjectOrder`。
- 移出按钮调用现有 `useSidebarProjectRemove`，复用确认、Host 能力检查和 `removeProjectFromHosts`。
- 项目行保留原有箭头排序，拖动柄不占用项目名称布局列。

## 绿测

```text
cd packages/app
npx vitest run src/screens/projects-screen.test.tsx src/projects/project-remove.test.ts --bail=1
```

结果：15 tests passed。

```text
npm run test:e2e --workspace=@getpaseo/app -- --grep "drags project rows into a new order|removes a project from settings after confirmation"
```

结果：2 passed。覆盖鼠标拖动排序和确认后移出项目。

## 变异敏感性

临时让列表直接渲染 `hostProjects` 而不是 `orderedHostProjects`，拖动排序测试失败；恢复后通过。移出按钮测试在实现前因缺少按钮失败。

## 验证

- `npm run typecheck --workspace=@getpaseo/app`：通过。
- `npm run lint -- <changed files>`：0 warnings / 0 errors。
- `npm run format:check`：通过。
