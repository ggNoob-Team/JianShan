# 用户消息气泡风格 TDD 证据

## 结论

在「设置 → 聊天」增加用户消息气泡风格选择，提供经典、极简、柔光、强调、纸页、终端、墨夜 7 种风格，默认使用极简。风格只作用于用户消息气泡，助手消息、工具调用、系统通知与时间线折叠逻辑不变；选择立即生效并持久化，设置页内提供实时预览。

## 行为矩阵

| 场景       | 期望行为                                                                        | 覆盖                                          |
| ---------- | ------------------------------------------------------------------------------- | --------------------------------------------- |
| 默认值     | 新安装和缺少字段的旧设置默认 `minimal`                                          | `storage.test.ts`                             |
| 合法持久化 | 7 种风格均可保存、读取并跨重载保持                                              | `storage.test.ts`、E2E                        |
| 非法值回退 | 未知风格回退 `minimal`，不破坏设置读取                                          | `storage.test.ts`                             |
| 主题解析   | 显式浅色/深色主题、自适应、插件主题和缺失插件回退均解析为正确色系               | `color-scheme.test.ts`、E2E                   |
| 风格解析   | 7 种风格在浅色和全部深色主题下解析出对应颜色、圆角、边框、阴影、字体和装饰      | `user-message-bubble-style.test.ts`           |
| 对比度     | 所有风格在所有内置主题下正文对比度 ≥ 4.5:1                                      | `user-message-bubble-style.test.ts`           |
| 经典回归   | Classic 保持原 0.24 阴影、1px 描边和原气泡布局                                  | `user-message-bubble-style.test.ts`、E2E      |
| 设置切换   | 在「设置 → 聊天」选择风格后立即写入设置，设置内预览同步，返回聊天后气泡立即应用 | `user-message-bubble-style.spec.ts`           |
| 终端风格   | Terminal 使用等宽字体和装饰性 `›` 前缀，复制内容不包含前缀                      | `user-message-bubble-style.spec.ts`           |
| 响应式     | 设置页与聊天页在桌面和 390px 移动端无横向溢出                                   | `user-message-bubble-style.spec.ts`、截图目检 |

## 红证据

- 设置存储未增加 `userMessageStyle` 时，默认值测试失败：`expected undefined to be 'minimal'`；增加字段与 `.catch("minimal")` 后，
  `npx vitest run src/hooks/use-settings/storage.test.ts -t "user message bubble" --bail=1` 为 `10 passed | 110 skipped`。
- 气泡 token 测试改用显式 `colorScheme` 和 Tonal 绝对叠层后，旧实现因签名不匹配失败：
  `TypeError: Cannot read properties of undefined (reading 'surface3')`。
- 主题色系解析器尚未创建时，`src/appearance/color-scheme.test.ts` 失败：
  `Cannot find module './color-scheme'`。
- 首轮真实浏览器验证发现两个问题：终端文字被全局界面字体规则覆盖为系统无衬线字体；390px 布局切换时测试在重挂载瞬间读取旧节点。已分别通过
  `data-pmono` 排除根字体规则，以及等待紧凑布局和重试 `boundingBox` 修复。

## 绿证据

- 单元测试：
  `npx vitest run src/hooks/use-settings/storage.test.ts src/styles/user-message-bubble-style.test.ts src/appearance/color-scheme.test.ts src/i18n/resources.test.ts --bail=1`
  → `4 passed (4)`、`172 passed (172)`。
- 类型检查：`npm run typecheck --workspace=@getpaseo/app` → exit 0。
- Lint：`npm run lint -- <23 个变更 TS/TSX 文件>` → `0 warnings and 0 errors`。
- 格式：`npm run format:check -- <23 个变更 TS/TSX 文件>` → 通过。
- 浏览器 E2E：
  - `npx playwright test --project=browser e2e/browser/user-message-bubble-style.spec.ts` → `2 passed (29.3s)`。
  - `npx playwright test --project=browser e2e/browser/agent-message-submission.spec.ts -g "keeps the bubble shadow"` → `1 passed (14.7s)`。
- 实际浏览器验证：依次切换 7 种设置预览并检查浅色、Claude 深色、390px 移动端、聊天 Terminal 与 Classic 截图；确认无横向溢出、终端等宽字体和 `›` 前缀正确、复制内容仍为原文、Classic 阴影和 1px 描边保持一致。
- Unistyles Babel 转换检查：`bubble`、`text`、`textCompact`、`overlayFill`、`overlayBorder`、`rail`、`prefix`、`prefixCompact` 均生成 `uni__dependencies: [0]`，主题变化时会更新原生 ShadowRegistry。

## 变异敏感性

- 将 `DEFAULT_USER_MESSAGE_BUBBLE_STYLE` 从 `minimal` 改为 `classic`：默认值测试失败
  `expected 'classic' to be 'minimal'`；恢复后通过。
- 将 Classic 阴影透明度从 `0.24` 改为 `0.08`：token 测试失败；恢复后 `7 passed (7)`。
- 将深色 Accent 与 Tonal 强调色从 `accentBright` 改为始终使用 `accent`：主题叠层测试失败；恢复后 `7 passed (7)`。
- 将 Terminal 前缀 `›` 改为空格：真实浏览器 E2E 失败 `Expected substring: "›"`；恢复后 `1 passed (1)`。

## 未验证 / 边界

- 本轮未构建或安装新的 Android/iOS 包；当前已安装的安卓包需重新打包安装后才能看到新设置和气泡样式。
- 本轮仅修改 App，不涉及 daemon 或协议，daemon 无需重新构建。
- 本机无 `myagents` CLI，因此红绿、敏感性和验证证据手动记录在本文件。
- Metro 开发日志中出现的既有循环依赖与 SVG 相关开发警告来自未改动模块，不影响本次测试结果。
