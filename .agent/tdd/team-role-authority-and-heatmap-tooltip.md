# 团队角色权威来源与热力图 Hover TDD 证据

## 结论

团队入口和 Host 概览不能把配对链接中的 `HostProfile.role` 当作权威值。daemon 的
`admin/roles.json` 才是管理台和客户端共用的角色来源。状态接口现在按当前会话的
`clientName` 返回实时 `clientRole`；客户端优先使用该值，并同步回 HostProfile。
旧 daemon 不返回角色字段时才回退到配对缓存。

## 行为矩阵

| 场景                              | 期望行为                                           | 覆盖                                           |
| --------------------------------- | -------------------------------------------------- | ---------------------------------------------- |
| daemon 中角色为 admin             | 状态接口返回 `clientRole: admin`                   | `daemon-session.test.ts`、`session.test.ts`    |
| daemon 中角色为 member            | 状态接口返回 `clientRole: member`                  | `daemon-session.test.ts`                       |
| 有名称但无显式角色记录            | 返回 `member`，不继承旧缓存 admin                  | `daemon-session.test.ts`                       |
| 新 daemon 返回 `clientRole: null` | 不恢复 HostProfile 里的旧 admin                    | `host-client-identity.test.ts`                 |
| 旧 daemon 不返回角色字段          | 回退到 HostProfile 缓存                            | `host-client-identity.test.ts`                 |
| Host 概览                         | admin 显示“名称 · 管理员/Admin”，member 只显示名称 | `host-client-identity.test.ts`、浏览器 E2E     |
| 团队入口                          | 仅具名 admin 显示                                  | `host-client-identity.test.ts`、浏览器 E2E     |
| 客户端热力图                      | 每个有数据的格子 hover 显示“日期 起止时间 · 时长”  | `team-screen-model.test.ts`、`team-screen.tsx` |
| 管理台热力图                      | hover/focus 显示同样信息，并处理左右边缘对齐       | `team-reference-heatmap.test.ts`               |

## 红证据

- `daemon-session.test.ts` 新增 admin/member 角色用例后，旧 payload 缺少 `clientName/clientRole`，测试失败。
- 新增 `host-client-identity.test.ts` 时模块不存在，测试启动失败。
- 新增热力图标签用例后 `formatTeamHeatmapCellLabel` 不存在，测试失败并报 `not a function`。

## 绿证据

- `npx vitest run src/server/session.test.ts src/server/session/daemon/daemon-session.test.ts src/server/admin/ui/team-reference-heatmap.test.ts --bail=1`：173 passed。
- `npx vitest run src/runtime/host-client-identity.test.ts src/screens/team-screen-model.test.ts --bail=1`：17 passed。
- `npx vitest run src/messages.wire-compat.test.ts --bail=1`：19 passed。
- `npm run test:e2e -- e2e/browser/team-role-authority.spec.ts`：1 passed。用例只写 daemon `roles.json`，不提供 HostProfile role；团队入口恢复、HostProfile 同步为 admin、Host 概览显示角色名称和管理员类型。
- `npm run typecheck --workspace=@getpaseo/app`：passed。
- `npm run typecheck --workspace=@getpaseo/server`：passed。
- `npm run typecheck --workspace=@getpaseo/protocol`：passed。
- 定向 lint：0 warnings，0 errors。

## 变异敏感性

1. daemon 角色查询改为恒为 `null`：admin 角色用例失败，恢复后通过。
2. 客户端改为忽略 daemon 权威角色：实时身份优先级用例失败，恢复后通过。
3. 热力图结束时间改为等于开始时间：标签用例失败，恢复后通过。
4. 移除管理台 hover 显示规则：CSS/标记用例失败，恢复后通过。

## 未覆盖范围

- 没有连接真实移动设备做触摸验证；移动端仍保留可访问标签，管理台 hover 规则面向桌面指针和键盘焦点。
- 没有在用户当前安装包上执行升级；升级路径由隔离 daemon 和真实浏览器存储的 E2E 覆盖。
