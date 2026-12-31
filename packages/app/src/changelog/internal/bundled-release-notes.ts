const ENGLISH_RELEASE_NOTES = `## 0.15.13 - 2026-12-31

- fix(release): validate desktop plugins and recover draft releases

## 0.15.12 - 2026-12-31

- 132e0ffb7 Merge origin/main into main to reconcile local Dev and remote branding changes
- b81efd8b5 Merge Dev About version display fix
- e784f59bf Merge DEV004 live status and macOS development publishing into local main
- 0aa52fda8 Merge hardcoded Dev static-asset server, macOS Dev signing fixes, and model picker fallback into main
- 339bf2d4c feat(desktop): hardcode 1.14.71.109 Dev static-asset server and fix macOS Dev signing
- d05f135ef Merge sidebar shortcuts and session history restoration from origin/main
- a34fa43fd Merge chat provider picker navigation fix from origin/main
- 8546e090f Merge in-place model switching and grouped session history from origin/main
- 2b5480d8e Merge commit 'c20985561bc5de47741a44e4fca872e03fe3bf5c'
- 77851fed9 test: align terminal replay, local jobs and timeline fixtures with current APIs
- cec46fbda Merge TDD coverage tests from design-full-repo-tdd-coverage
- aa48a117e a
- Merge 千岛湖 branding and restored settings menus into main
- feat: unify 千岛湖 branding and restore dedicated app and host settings menus
- docs(portal): point the macOS development download to verified 0.14.11-DEV004
- fix(dev): cache the packaged shell identity without breaking the About page
- Integrate main sidebar updates and the Dev desktop signing and WebSocket fixes for DEV004
- fix(app): restore configurable sidebar shortcuts and searchable session history
- feat(dev): publish isolated macOS Dev builds with pinned live UI and visible renderer status
- fix(app): restore provider navigation from an existing chat model picker
- feat: switch models in-place with grouped session history and workspace continuity
- feat(dev): add isolated Mac and HarmonyOS builds with paired Metro hot reload
- fix(release): disable store self-check for HarmonyOS invitation tests
- docs(portal): update macOS development downloads to 0.14.8-DEV002
- fix(release): validate and resume HarmonyOS invitation drafts before review

## 0.14.11 - 2026-12-30

- feat(release): manage Harmony signing uploads and private unsigned HAP builds
- fix(release): unblock local builds, report live progress and protect draft assets

## 0.14.10 - 2026-12-29

自动发布更新

## 0.14.8 - 2026-12-25

JianShan is now QianDaoLake. You can run tasks on shared computers, customize your message bubbles, and restart a Dream direction without losing the conversation.

### Upgrading

- Stop the old daemon before starting QianDaoLake. If ~/.qiandaolake does not exist, the first launch copies persistent data from ~/.paseo. Keep the old directory for existing worktrees and saved paths. The two directories are not merged.

### Added

- Give shared devices recognizable names with remarks. Agents can look up authorized devices, run commands with or without a workspace, check job progress, and delegate project tasks.
- Choose from seven styles for your own messages in Settings → Chat and preview changes immediately.
- See the status of each Dream direction and restart from a selected node while keeping the same agent, workspace, and conversation.

### Improved

- Long conversations load older messages in smaller pages and fetch tool details when you expand a call.

## 0.14.7 - 2026-12-09

Reference-style Dream direction graphs, compact round details, stable graph interaction, and direction-level forks.

### Added

- Added a direction-level fork sheet that creates a new branch from the latest forkable round.
- Added always-visible round summaries with expandable decision, evidence, timing, gap, and next-action details.
- Added balanced left and right branch expansion for compact latest-round chains.

### Improved

- Dream direction graphs now use the reference dark-grid layout, active-lineage coloring, fixed-screen connector overlays, free panning, and no maximum zoom limit.
- All direction pages load before rendering, with responsive layouts for desktop, tablet, and phone widths.
- The direction detail panel can collapse to give the graph the full width.

### Fixed

- Fixed expanded-round overlap, main-trunk alignment, branch allocation, round-chain connectors, and progress summary visibility.

## 0.14.6 - 2026-12-07

Dream evolution direction branches and node forks, project drag ordering, and team-session shortcuts.

### Added

- Added a direction-branch Dream evolution graph with round progress and pagination.
- Added node-level conversation forking from the evolution graph.
- Added drag ordering and removal for projects in host settings.
- Added navigation from team sessions to their agents.

### Improved

- Dream evolution supports the progress-based myAgents MCP contract and falls back to myAgents HTTP when needed.
- Latest evolution branches stay on the right, and progress labels avoid overlapping.
- Host groups and the sidebar now honor the configured project order.

### Fixed

- Fixed Dream evolution pagination and branch separation for direction graphs.

## 0.14.5 - 2026-12-02

Dream evolution tabs, agent conversation forking, project ordering, and more accurate team activity.

### Added

- Added a Dream evolution tab for dream agents, with a read-only myAgents evolution graph and feature-gated daemon support.
- Added paseo agent fork to fork an agent conversation at a message boundary.
- Added project ordering controls in host settings.

### Improved

- Team analytics now merges virtual activity into matching roles.
- Host project sections keep their collapse state independently while preserving the configured order.

### Fixed

- Kept host project section collapse state isolated between sections.

## 0.14.4 - 2026-11-30

Device activity visibility, local-host roles and an embedded admin console, safer relay sharing, and HarmonyOS and Windows polish.

### Added

- Added a device activity list to host settings, with connection and recent activity details.
- Added local-host role setup when creating a workspace.
- Embedded the local admin console in the desktop app and opened it in an in-app WebView.
- Required a role name when pairing a device.

### Improved

- Team analytics now defaults to one day, resolves roles from the daemon, and labels heatmaps more clearly.
- Sharing a local host over Relay now asks for confirmation.
- Windows desktop installations now add the Paseo CLI to PATH.
- HarmonyOS now opens the gallery directly and registers all web bridges through one controller.

### Fixed

- Preserved the original message sender when a remote agent accesses a local host.
- Detected local hosts added manually to the host list.
- Refreshed the Android splash branding.

## 0.14.3 - 2026-11-25

Local host auto-registration, a local admin console entry, and safer desktop data migration.

### Added

- Auto-registered local hosts on remote daemons with the host's consent.
- Added a local admin console settings entry in the desktop app.

### Improved

- Release packaging now syncs workspace versions and unpacks the admin UI for desktop builds.

### Fixed

- Preserved existing Paseo user data when the desktop app's identity changed after the rename.

## 0.14.2 - 2026-11-24

Android update checks, quieter ownership labels, workspace-scoped owner fallback, and persistent Archify generator tabs.

### Added

- Added update checks on Android, so the app can tell when a newer APK is available.

### Improved

- Hid virtual ownership labels where they added noise.

### Fixed

- Scoped the workspace owner fallback to the workspace instead of leaking across workspaces.
- Kept Archify generator agent tabs open while inspecting diagram rows.

## 0.14.1 - 2026-11-23

Screenshot annotations, virtual ownership for dream workspaces, richer message feedback, and Archify generator inspection.

### Added

- Added a screenshot annotation workflow for marking up captures before sharing.
- Added Archify generator-agent inspection from diagram rows.
- Added message shadows and a completion time in the turn footer.

### Improved

- Dream-prefixed workspaces without a role now attribute to the virtual "筑梦" role, and dream agents inherit the workspace owner.
- Restored the composer gallery shortcut.

### Fixed

- Show only the completion time in the turn footer instead of duplicating timestamps.

## 0.14.0 - 2026-11-19

Cross-host file handoff, clearer team host states, role-aware workspaces, and local Git workspace choice.

### Added

- Added cross-host file handoff, so an agent can send files to another connected host.
- Added role ordering and virtual ownership views to the admin console.
- Kept the local workspace choice for Git projects.

### Improved

- Team analytics now distinguishes offline and unsupported hosts and matches the admin styling.
- Note details stay inside the workspace dialog.

### Fixed

- Enforced role ownership for agent-created workspaces.

## 0.13.9 - 2026-11-17

Worktree-first Git workspaces, per-client host registrations, prefetched workspace notes, and a team analytics refresh.

### Added

- Git workspaces now default to worktrees, so new workspaces get an isolated checkout.
- Workspace notes open in a prefetched dialog instead of waiting for a separate load.
- The team analytics dashboard now matches the admin reference layout.

### Fixed

- Host registrations are isolated per client, so one client's pairing cannot leak into another client's host list.

### Improved

- Added a second HarmonyOS AppGallery test link to the download page.

## 0.13.8 - 2026-11-16

Team roles, an embedded team view, steadier directory sync, and full Codex history on resume.

### Added

- Added pairing roles, so a host can grant a client a role when it pairs.
- Added the admin team view and embedded it in the client, with per-member sessions, questions and model usage.
- Added a date-range selector to the team view.

### Improved

- Kept directory subscriptions alive while a demand refresh is in flight, so release/reacquire cycles cannot reject the refresh promise.

### Fixed

- Fixed reopening an idle Codex agent showing only the tail of the thread; the persisted transcript now loads before the live window.
- Fixed the team view ignoring the selected date range.

## 0.13.24 - 2026-11-06

JianShan branding, QR pairing on HarmonyOS, workspace link tabs, faster startup, and a composer that stays put.

### Added

- Added QR-code pairing on HarmonyOS, so a phone can scan a host invitation directly.
- Added an option to open links in workspace WebView tabs without leaving the current flow.
- Renamed the visible client and startup identity to JianShan, with a new startup mark and HarmonyOS icon.
- Kept the quick-input composer pinned to the bottom while editing.

### Improved

- Split the startup bundle and loaded icons and KaTeX on demand to reduce first-screen work.
- Cached HarmonyOS shell assets to speed up repeat launches.
- Bounded workspace hydration to two seconds so an offline host no longer leaves the app stuck on the splash screen.
- Updated the download site to serve the latest APK from GitHub Releases.

### Fixed

- Fixed the app sometimes remaining on the splash screen when settings or workspace hydration stalled.
`;

const CHINESE_RELEASE_NOTES = `## 0.15.13 - 2026-12-31

- fix(release): validate desktop plugins and recover draft releases

## 0.15.12 - 2026-12-31

- 132e0ffb7 Merge origin/main into main to reconcile local Dev and remote branding changes
- b81efd8b5 Merge Dev About version display fix
- e784f59bf Merge DEV004 live status and macOS development publishing into local main
- 0aa52fda8 Merge hardcoded Dev static-asset server, macOS Dev signing fixes, and model picker fallback into main
- 339bf2d4c feat(desktop): hardcode 1.14.71.109 Dev static-asset server and fix macOS Dev signing
- d05f135ef Merge sidebar shortcuts and session history restoration from origin/main
- a34fa43fd Merge chat provider picker navigation fix from origin/main
- 8546e090f Merge in-place model switching and grouped session history from origin/main
- 2b5480d8e Merge commit 'c20985561bc5de47741a44e4fca872e03fe3bf5c'
- 77851fed9 test: align terminal replay, local jobs and timeline fixtures with current APIs
- cec46fbda Merge TDD coverage tests from design-full-repo-tdd-coverage
- aa48a117e a
- Merge 千岛湖 branding and restored settings menus into main
- feat: unify 千岛湖 branding and restore dedicated app and host settings menus
- docs(portal): point the macOS development download to verified 0.14.11-DEV004
- fix(dev): cache the packaged shell identity without breaking the About page
- Integrate main sidebar updates and the Dev desktop signing and WebSocket fixes for DEV004
- fix(app): restore configurable sidebar shortcuts and searchable session history
- feat(dev): publish isolated macOS Dev builds with pinned live UI and visible renderer status
- fix(app): restore provider navigation from an existing chat model picker
- feat: switch models in-place with grouped session history and workspace continuity
- feat(dev): add isolated Mac and HarmonyOS builds with paired Metro hot reload
- fix(release): disable store self-check for HarmonyOS invitation tests
- docs(portal): update macOS development downloads to 0.14.8-DEV002
- fix(release): validate and resume HarmonyOS invitation drafts before review

## 0.14.11 - 2026-12-30

- feat(release): manage Harmony signing uploads and private unsigned HAP builds
- fix(release): unblock local builds, report live progress and protect draft assets

## 0.14.10 - 2026-12-29

自动发布更新

## 0.14.8 - 2026-12-25

见山更名为千岛湖（QianDaoLake）。你可以在共享设备上执行任务、自定义消息气泡，并保留当前对话重启筑梦方向。

### 升级提示

- 启动新版前请先停止旧版守护进程。若 ~/.qiandaolake 尚不存在，首次启动会从 ~/.paseo 复制持久化数据。两个目录不会自动合并，请保留旧目录，已有工作树和已保存的路径可能仍会用到它。

### 新增

- 共享设备支持设置备注。Agent 可按名称或备注查找已授权的设备、执行命令、查看进度和委派项目任务。执行系统命令无需先创建工作区。
- 在「设置 → 聊天」中可选择七种用户消息气泡样式，并实时预览效果。
- 筑梦进化图显示各个方向的状态。选中节点重启方向时，可保留当前 Agent、工作区和对话历史。

### 改进

- 长对话分批加载较早的消息，展开工具调用时再加载详情，减少翻阅历史时的数据传输。

## 0.14.7 - 2026-12-09

参考样式筑梦方向进化图、紧凑轮次详情、稳定的图谱交互，以及方向级分叉。

### 新增

- 新增方向级分叉弹窗，使用最新可分叉轮次创建新分支。
- 轮次列表始终显示摘要，并可展开查看决策、证据、时间、目标差距和下一步。
- 左右两侧分支采用平衡展开，只展示最近轮次的紧凑链路。

### 改进

- 筑梦方向图采用参考样式的深色网格布局、活动路线配色、固定屏幕尺寸连线覆盖层、自由平移和无最大缩放限制。
- 渲染前加载全部方向分页，并适配桌面、平板和手机宽度。
- 方向详情面板可收起，让图谱使用完整宽度。

### 修复

- 修复展开轮次重叠、主干对齐、分支分配、轮次链路连线和摘要显示问题。

## 0.14.6 - 2026-12-07

筑梦进化图方向分支与节点分叉、项目拖拽排序，以及团队会话跳转 Agent。

### 新增

- 筑梦进化图新增方向分支视图，展示轮次进度并支持分页。
- 支持从进化图节点直接分叉 Agent 对话。
- 主机设置支持拖拽调整项目顺序和移除项目。
- 团队会话可直接跳转到对应 Agent。

### 改进

- 筑梦进化支持基于进度的 myAgents MCP 协议，并在需要时回退到 myAgents HTTP。
- 最新进化分支保持在右侧，进度标签避免重叠。
- 主机分组和侧边栏会遵循配置后的项目顺序。

### 修复

- 修复方向进化图的分页与分支分离问题。

## 0.14.5 - 2026-12-02

筑梦进化图标签页、Agent 对话分叉、项目排序，以及更准确的团队活动统计。

### 新增

- 筑梦 Agent 新增「进化图」标签页，以只读方式展示 myAgents 进化过程，并由 daemon 能力开关控制。
- 新增 paseo agent fork，可在指定消息边界分叉 Agent 对话。
- 主机设置支持调整项目顺序。

### 改进

- 团队分析会将虚拟活动合并到匹配的角色。
- 主机项目分组保留各自折叠状态，同时维持配置后的项目顺序。

### 修复

- 修复主机项目分组的折叠状态相互影响的问题。

## 0.14.4 - 2026-11-30

主机设备活动、本地主机角色与内嵌管理台、更安全的 Relay 共享，以及 HarmonyOS 和 Windows 体验改进。

### 新增

- 主机设置新增设备活动列表，展示连接状态和最近活动。
- 新建工作区时可配置本地主机角色。
- 桌面端内嵌本地管理台，并可通过应用内 WebView 打开。
- 配对设备时必须填写角色名称。

### 改进

- 团队分析默认选中一天，角色信息改为从 daemon 获取，并优化热力图标签。
- 通过 Relay 共享本地主机前增加确认。
- Windows 桌面端安装 CLI 时会自动加入 PATH。
- HarmonyOS 相册入口直接打开系统相册，并统一注册 Web bridge。

### 修复

- 保留远端访问本地主机时的原始消息发送者。
- 识别手动添加到主机列表的本地主机。
- 更新 Android 启动页品牌图标。

## 0.14.3 - 2026-11-25

本地主机自动注册、本地管理台入口,以及更安全的桌面端数据迁移。

### 新增

- 经主机同意后,自动把本地主机注册到远端 daemon。
- 桌面端新增本地管理台设置入口。

### 改进

- 发布打包流程同步 workspace 版本,并在桌面构建中解包管理 UI。

### 修复

- 重命名后桌面端应用身份变化时,保留已有的 Paseo 用户数据。

## 0.14.2 - 2026-11-24

Android 更新检查、更安静的归属标签、按工作区限定所有者回退,以及保持打开的 Archify 生成器标签页。

### 新增

- Android 端新增更新检查,可以发现新的 APK 版本。

### 改进

- 在会干扰阅读的位置隐藏虚拟归属标签。

### 修复

- 工作区所有者回退限定在当前工作区内,不再串到其他工作区。
- 查看 Archify 图表行时保持生成器 Agent 标签页打开。

## 0.14.1 - 2026-11-23

截图标注、筑梦工作区的虚拟归属、更丰富的消息反馈,以及 Archify 生成器 Agent 查看。

### 新增

- 新增截图标注工作流,分享前可以直接在截图上标记。
- Archify 支持从图表行直接查看生成器 Agent。
- 消息增加阴影和回合完成时间。

### 改进

- 无角色名的 dream 工作区归属虚拟角色「筑梦」,dream Agent 继承工作区所有者的归属。
- 恢复输入框的相册快捷入口。

### 修复

- 回合底部只显示完成时间,不再重复时间戳。

## 0.14.0 - 2026-11-19

跨主机文件传交、更清晰的团队主机状态、角色化工作区，以及 Git 项目的本地工作区选择。

### 新增

- 新增跨主机文件传交，Agent 可以把文件发送到另一台已连接主机。
- 管理端新增角色排序和虚拟归属视图。
- Git 项目保留本地工作区选择。

### 改进

- 团队分析区分离线与不支持的主机，并与管理端样式对齐。
- 笔记详情保持在当前工作区对话框内打开。

### 修复

- 修复 Agent 创建工作区的角色归属校验问题。

## 0.13.9 - 2026-11-17

Git 工作区默认使用 worktree、按客户端隔离主机注册、预取工作区笔记，以及团队分析看板更新。

### 新增

- 新建 Git 工作区默认使用 worktree，获得独立的工作目录。
- 工作区笔记改为预取后在对话框中打开，减少等待。
- 团队分析看板已与管理员参考布局对齐。

### 修复

- 主机注册按客户端隔离，避免一个客户端的配对信息影响另一个客户端。

### 改进

- 下载页新增第二个 HarmonyOS AppGallery 测试入口。

## 0.13.8 - 2026-11-16

角色配对、内嵌团队视图、更稳定的目录同步，以及恢复完整的 Codex 历史记录。

### 新增

- 配对时可为客户端指定角色。
- 新增管理端团队视图，并内嵌到客户端，可查看成员的会话、提问和模型消耗。
- 团队视图新增日期范围选择。

### 改进

- 目录同步在按需刷新进行期间保持订阅，避免释放/重新获取时拒绝刷新 promise。

### 修复

- 修复重新打开空闲 Codex 代理时只显示会话尾部的问题；现在会先读取持久化记录，再收窄到实时窗口。
- 修复团队视图未按所选日期范围统计的问题。

## 0.13.24 - 2026-11-06

见山品牌焕新、HarmonyOS 扫码配对、工作区链接标签页、启动性能优化，以及固定在底部的快捷输入栏。

### 新增

- HarmonyOS 支持扫描二维码配对，可直接扫描主机邀请。
- 链接可在工作区 WebView 标签页中打开，不必离开当前工作流。
- 客户端可见名称和启动标识更新为“见山”，同步更换 HarmonyOS 图标。
- 快捷输入栏固定在底部，编辑时保持可见。

### 改进

- 拆分启动包并按需加载图标与 KaTeX，减少首屏加载工作。
- 缓存 HarmonyOS 静态资源，加快重复启动。
- 为工作区 hydration 设置 2 秒上限，主机离线或设置读取卡住时不再一直停在启动页。
- 发布下载页改为从 GitHub Releases 获取最新 APK。

### 修复

- 修复设置或工作区数据加载停滞时应用可能一直停留在启动页的问题。
`;

export function resolveBundledReleaseNotes(language: string): string {
  return language.toLowerCase().startsWith("zh") ? CHINESE_RELEASE_NOTES : ENGLISH_RELEASE_NOTES;
}
