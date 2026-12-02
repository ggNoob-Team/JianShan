# 设置页项目排序

## 行为矩阵

- 设置 > Host > 项目列表按 `sidebar-order-store.projectOrder` 展示，而不是始终按名称展示。
- 点击项目行的上移/下移按钮只调整项目顺序，不触发行跳转。
- 排序写回同一份 `projectOrder`，Workspaces 的项目分组和 Host 分组都立即使用新顺序。
- 未出现在持久化顺序里的新项目会被追加，不会覆盖已有项目顺序。
- 桌面、移动端和鸿蒙共用 React Native 行组件与按钮，不使用平台专属手势。
- 项目详情导航、Host 过滤、错误提示和图标加载保持不变。

## 红测

`packages/app/src/screens/projects-screen.test.tsx` 新增：

- 按共享 Workspaces 顺序渲染项目。
- 点击下移后更新行顺序和共享 `projectOrder`。

实现前运行：

```text
cd packages/app
npx vitest run src/screens/projects-screen.test.tsx --bail=1
```

结果：顺序测试失败，设置页仍按输入顺序渲染。

补充红测：`sidebar-projection.test.ts` 新增 Host 分组内的项目顺序用例。实现前 Host
section 仍按名称排序，得到 `Alpha project, Zeta project`，与共享顺序相反。

## 实现

- 设置页读取 `projectOrder`，通过 `applyStoredOrdering` 排列当前 Host 的项目。
- 新项目用 `appendMissingOrderKeys` 追加到共享顺序。
- 上移/下移使用 `hasVisibleOrderChanged` 与 `mergeWithRemainder` 写回 `setProjectOrder`。
- 行内箭头按钮阻止事件冒泡，避免调整顺序时进入项目详情。
- 项目分组通过 `composeWorkspaceStructure` 读取同一份顺序。
- Host 分组把同一份 `projectOrder` 传进 `buildHostGroups`，Host 内项目 section 按全局顺序排列；未进入顺序表的新项目保持名称排序并排在后面。

## 绿测

```text
cd packages/app
npx vitest run src/screens/projects-screen.test.tsx --bail=1
```

结果：10 tests passed。

```text
npm run test:e2e --workspace=@getpaseo/app -- --grep "reorders projects in host settings"
```

结果：1 passed。覆盖桌面设置页排序、返回后 Workspaces 项目分组和 Host 分组顺序，以及 390px 移动视口下排序按钮可见。

## 变异敏感性

临时让设置页直接渲染 `hostProjects` 而绕过 `applyStoredOrdering`，共享顺序测试失败；恢复实现后通过。说明测试确实覆盖了设置页与 Workspaces 共用顺序的行为。

## 验证

- `npm run typecheck --workspace=@getpaseo/app`：通过。
- `npm run lint -- <changed files>`：0 warnings / 0 errors。
- `npm run format:check`：通过。
