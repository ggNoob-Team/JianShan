# Host 项目 section 折叠隔离

## 行为矩阵

- 同一项目出现在两个 Host 下：两个 section 使用不同的折叠 key；折叠一个不会改变另一个。
- 同一 Host 下不同项目：仍各自折叠。
- 项目模式：继续使用项目级 view key，不改变原有折叠行为和持久化键。
- Host 分组本身：继续使用 Host group key，不影响 Host 整体折叠。

## 红测

`packages/app/src/components/sidebar/sidebar-projection.test.ts` 新增
“gives each host's copy of a project its own collapse key”。

实现前运行：

```text
npx vitest run packages/app/src/components/sidebar/sidebar-projection.test.ts --bail=1
```

结果：失败，两个 Host 的 section 都没有独立 collapse key（`undefined === undefined`）。

## 最小实现

- `HostProjectSection` 增加 Host 作用域的 `collapseKey`。
- `hostProjectSectionCollapseKey(serverId, projectViewKey)` 生成稳定且不会与项目级 key 冲突的键。
- Host project section 的读取和切换都改用 `collapseKey`；项目模式仍使用原有 `viewKey`。

## 绿测

```text
npx vitest run packages/app/src/components/sidebar/sidebar-labels.test.ts packages/app/src/components/sidebar/sidebar-projection.test.ts --bail=1
```

结果：14 tests passed。

```text
npm run test:e2e --workspace=@getpaseo/app -- --grep "collapses the same project independently for each host"
```

结果：1 passed。测试 fixture 的 seed client 显式使用 `测试角色`，因为当前创建 workspace 会被角色校验拦截。

## 变异敏感性

临时把 `collapseKey` 改回 `projectViewKey`，上述 projection 测试失败；恢复实现后通过。说明测试确实覆盖了跨 Host 共用折叠键的回归。

## 验证

- `npm run typecheck --workspace=@getpaseo/app`：通过。
- `npm run lint -- <changed files>`：0 warnings / 0 errors。
- `npm run format:check`：通过。
