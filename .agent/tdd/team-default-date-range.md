# 团队页面默认日期范围 TDD 证据

## 结论

客户端团队页和 Web 管理台团队页的默认查询范围统一为最近 1 天，即默认选中当天。

## 行为矩阵

| 场景                     | 期望行为                                           | 覆盖                                 |
| ------------------------ | -------------------------------------------------- | ------------------------------------ |
| 客户端团队页首次打开     | 日期范围从当天到当天，`days = 1`                   | `team-screen-model.test.ts`          |
| Web 管理台团队页首次打开 | `defaultRange()` 返回 `start = today, end = today` | `team-reference-heatmap.test.ts`     |
| 用户手动选择范围         | 原有 1/2/7/30 天和自定义选择逻辑不变               | 现有团队日期测试、管理台日期选择逻辑 |

## 红证据

- 客户端新增默认天数断言后 `DEFAULT_TEAM_DATE_RANGE_DAYS` 不存在，测试失败。
- 管理台新增默认范围断言后，脚本仍返回 `addDays(today, -6)`，测试失败。

## 绿证据

- `npx vitest run src/screens/team-screen-model.test.ts --bail=1`：13 passed。
- `npx vitest run src/server/admin/ui/team-reference-heatmap.test.ts --bail=1`：3 passed。

## 变异敏感性

1. 客户端默认天数从 1 改回 7：对应测试失败，恢复后通过。
2. 管理台默认范围改回最近 7 天：对应测试失败，恢复后通过。

## 未覆盖范围

未在 Windows 客户端安装包和远端管理台做人工视觉验收；当前覆盖默认值计算和静态管理台脚本。
