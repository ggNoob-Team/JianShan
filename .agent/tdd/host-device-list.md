# 远程 Host 设备列表 TDD 证据

## 结论

主机设置新增“设备列表”，数据来自当前 Host 的入站 host 注册，只显示打开过
“允许此远程 Host 使用这台设备”的自动本地注册。设备名来自注册 label；在线状态来自反向
daemon 链接是否可控制；后台程序状态来自目标 daemon 的活动 Agent 数和控制会话数。
当前 Host 上来自该设备的控制会话也会按 `originServerId` 计入，因此目标 daemon 版本较旧时，
“当前正在控制此 Host”仍能显示后台活动。

## 行为矩阵

| 场景                             | 期望行为                                                   | 覆盖                                                   |
| -------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------ |
| 设备启用远程 Host 使用开关       | 当前 Host 的 `hosts.json` 写入 `autoRegistered=local` 注册 | `hosts.e2e.test.ts`                                    |
| 设备列表查询                     | 只返回 `autoRegistered=local`，排除手工添加 Host           | `hosts.e2e.test.ts`                                    |
| daemon 在线且 Agent/控制会话活动 | 在线，后台程序运行中                                       | `host-devices-model.test.ts`、`hosts.e2e.test.ts`      |
| daemon 在线且无活动              | 在线，后台程序空闲                                         | `host-devices-model.test.ts`、`hosts.e2e.test.ts`      |
| daemon 连接中且活动未知          | 连接中，后台程序未知                                       | `host-devices-model.test.ts`                           |
| daemon 在线但活动未知            | 在线，后台程序未知                                         | `host-devices-model.test.ts`                           |
| daemon 离线/异常/停用            | 离线，后台程序未运行                                       | `host-devices-model.test.ts`                           |
| 主机设置菜单                     | 支持 `devices` 路由，位于配对设备之后                      | `host-routes.test.ts`、`settings-screen.tsx`           |
| 旧 Host                          | 页面提示更新 Host，不调用不支持的新 RPC                    | `host-devices-page.tsx`、`hostDeviceList` feature flag |
| 协议                             | 新请求/响应可解析，旧客户端忽略新 capability               | `hosts.devices.test.ts`、`messages.ts`                 |

## 红证据

- 新增协议测试时 `HostsDevicesListRequestSchema` 不存在，解析访问报 `undefined.parse`。
- 新增客户端模型测试时 `host-devices-model.ts` 不存在。
- `normalizeHostSectionSlug("devices")` 返回 `null`。
- 服务端 E2E 报 `client.listHostDevices is not a function`。
- 活动计数接口不存在时，daemon 活动测试与服务端设备列表 E2E 失败。

## 绿证据

- `npx vitest run src/hosts.devices.test.ts --bail=1`：3 passed。
- `npx vitest run src/screens/settings/host-devices-model.test.ts src/i18n/resources.test.ts --bail=1`：45 passed。
- `npx vitest run src/server/session/daemon/daemon-session.test.ts --bail=1`：16 passed。
- `npx vitest run src/server/connected-hosts/hosts.e2e.test.ts --bail=1 -t "list controllable devices"`：1 passed；覆盖目标 daemon 活动、当前 Host 侧设备控制会话、daemon 在线空闲与离线状态。
- `npm run test:e2e -- e2e/browser/host-devices.spec.ts`：1 passed，真实浏览器中只渲染自动注册设备并显示两项状态列。
- app/server/protocol/client 类型检查通过。
- 定向 lint 通过。

## 变异敏感性

1. 服务端移除 `autoRegistered=local` 过滤后，手工 Host 会混入设备列表，E2E 失败；恢复后通过。
2. 服务端忽略目标 daemon 的活动计数后，控制会话活动用例失败；恢复后通过。
3. daemon 活动计数忽略运行中的 Agent 后，定向活动测试失败；恢复后通过。
4. 客户端把活跃 Agent/控制会话仍显示为空闲后，展示模型测试失败；恢复后通过。
5. 服务端忽略当前 Host 上来自设备源的控制会话后，设备列表活动计数少 1，E2E 失败；恢复后通过。

## 未验证范围

- 未在 Windows 客户端安装包中做最终视觉验收。
- 未连接多台真实设备验证长时间在线/离线与活动切换；状态映射、活动 RPC 和真实反向注册由隔离 daemon E2E 覆盖。
