# Clipopo 桌面端视觉改造路线图与交接记录

**基线规范**：[全局视觉规范](./visual-spec.md) · [设计禁忌](./ui-anti-patterns.md) · [实施与交接指南](./ui-implementation.md)

本文记录桌面端 UI / UX 分阶段改造范围、已锁定决策、涉及文件、验收条件与进度交接。任何 AI 或开发者接手前端改造前，应先阅读本文确认当前阶段边界。

## 视频接力交接

支持服务端采集的独立视频从「重新解析」或重复链接弹窗完整重抓时，均由服务端指定本机执行。另存保留原目录，不复制标签。仅整理已有字幕仍用本机队列。弹窗初始焦点放在顶部关闭按钮，避免 200% 缩放时直接滚到底部。Chrome 160 用隔离 IPC 验证固定亮暗、系统切换、减少动态效果、鼠标及 Tab、方向键、Enter、Esc 和关闭回焦，覆盖 900 × 640 至 1440 × 900、100%、125%、200% 等效缩放。116 个界面检查、8 次模拟桥调用通过，文字最低对比度 6.08，焦点最低 8.30。Windows 原生缩放待验。

正文时间点按媒体 ID 定位。忽略实况图和装饰媒体，重复引用同一音视频仍可跳转。无法唯一确定目标时展示原因。编译后的桌面渲染层在 Chrome 用隔离 IPC 和 8 秒视频验证 5 秒到 2 秒的定位、Shift+Tab、Tab、Enter、系统明暗切换、减少动态效果，以及 1200 × 780 的 100%、900 × 640 的 125%、1440 × 900 的 200% 缩放。无横向溢出，切换外观后继续播放。时间点文字对比度为 5.91 和 6.41，焦点为 8.10 和 7.34。Windows 原生窗口仍待确认。

Mac 常规启动的隔离客户端已验证 V2EX 和 Linux.do 同一任务接管、关页后继续、保存和同步。关页不自动提交。原标签读取失败时，主窗口和任务页显示原因并只提供「重新打开网页」作为恢复操作。用编译后的渲染层和隔离 IPC 验证两处提示、亮暗与系统主题、Tab、Enter、减少动态效果、900 × 640 至 1440 × 900 和 100%、125%、200% 等效视口。72 种状态与 108 次键盘操作通过，文字最低对比度 6.08，焦点 7.42。Windows 原生缩放待验。详见[公开链接验收记录](./reviews/2026-12-30-public-capture.md)。

独立视频在任务列表显示，长视频任务区分确认时长与网页验证。编译后的桌面界面通过隔离 IPC 检查了亮暗系统主题切换、Tab、Enter、继续和取消、减少动态效果与 840 × 620 下 125% CSS 缩放。原生时长确认对话框和 Windows 系统缩放待实机验证。

桌面完成通知展示缺字幕、原片未上云和仅有一张画面等原因。长标题截短，提示允许换行。用隔离事件验证亮暗主题、Tab、900 × 640 与 1200 × 780 窗口、100% 到 200% 缩放和 500 字标题，未遮挡操作或切换当前文档。文字对比度分别为 16.10 和 12.04。当前通知停留 3 秒，多条同时完成时可能互相覆盖。

## 桌面视频分析交接

已保存的音视频卡片增加语音转写、Flash / Pro 总结和视频抽帧。按钮使用共享组件，准备期间显示状态，取消后恢复焦点。使用编译后的渲染层和隔离 IPC 测试了系统明暗切换、Tab、Enter、取消后回焦、840 × 620 下 125% CSS 缩放和减少动态效果。继续覆盖了 Shift+Tab、失败和成功后回焦、100% 和 200% 缩放、切换主题后保留正文批注与播放位置。亮暗主题下说明文字对比度为 5.54 和 7.47，按钮为 16.10 和 13.21，焦点为 8.30 和 9.24。无原片且无可用时长时不展示无法执行的分析。原生确认框及 Windows 仍待实机验收。

## 桌面可靠性交接

草稿恢复可复制或另存，视频重解析默认副本，重复视频进入选择弹窗，手动归档失败在队列展示，设置页可展开附件明细。使用编译后的渲染层与隔离账号样本验证了草稿和重解析弹窗的系统明暗切换、键盘操作与 840 × 620 下 125% CSS 缩放。草稿关闭后焦点回到入口。原生原片确认框、Windows 系统缩放与真机播放仍需实机验收。

## 1. 改造目标与范围红线

本次视觉改造只重构界面表现、信息架构入口与交互体验，**保留所有现有业务能力、数据结构、IPC 契约与核心业务逻辑**：

- 网页剪藏与清洗、内置浏览器与站点登录态
- Markdown 阅读与编辑、源码切换、自动保存与防丢稿保护
- 视频采集、已有字幕与预览帧、重新生成笔记
- 云端保存、冲突处理、Markdown 导入导出、本地镜像与 CAS 附件管理
- 账号登录与多账号隔离、静默自动更新、剪藏黑匣子诊断与异常处理

涉及新增业务能力（如文件夹、收藏、标签导航系统）、修改 `packages/shared` 契约、SQLite / PostgreSQL 表结构或同步逻辑的需求，须单独规划并先走 ADR / 方案评审，不得混入视觉改造阶段。

## 2. 已锁定产品与工程决策

| 决策项     | 锁定方案                                                                                                                                                                                                                                                                                |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 窗口结构   | macOS 一体化融合标题栏（`hiddenInset`）+ Windows 原生窗控兼容；左栏默认 `240px`（可调 `200–320px`、可折叠）、顶栏 `44px`、主画布内嵌圆角卡片、右栏默认隐藏（可调 `240–360px`）、自动记忆布局状态                                                                                        |
| 侧边栏架构 | 重组既有功能入口：采集/新建、`⌘K` 全局搜索、分类导航、任务区域、按时间分组的文档列表、底部设置与同步摘要；正常同步降权，异常状态主动展示；为文件夹/收藏/标签预留扩展位                                                                                                                  |
| 读写模式   | 保留显式「阅读 / 编辑」双模式，防止误修改网页剪藏原文；共享固定文档骨架（标题置顶、轻量元信息行、完整属性移入右栏），切换模式/主题/宽度保持阅读锚点与草稿                                                                                                                               |
| 外观自定义 | 本机持久化（`clipopo.appearance.v1`）：主题（浅色/深色/跟随系统）、界面密度（紧凑/标准/宽松）、正文字号（`14–20px`）、正文行高（`1.5–2.0`）、阅读宽度（标准 `740px` / 宽屏 `1080px`）、迷你目录开关、减少动态效果（Phase 3 补齐列表悬停预览开关）；暂不开放任意主题色、圆角或阴影自定义 |
| 样式体系   | React + TypeScript + CSS Variables（原生 `light-dark()`）+ CSS Modules + Phosphor React；不引入 Tailwind CSS，暂不引入 Motion                                                                                                                                                           |
| 基础组件层 | `components/ui/` 统一封装组件。下拉和右键菜单共用 Radix 菜单项，其他浮层使用原生 `<dialog>` 或 Popover API，搜索保留本地匹配与全文检索                                                                                                                                                  |
| 组件预览页 | 开发环境提供独立双主题预览页（`pnpm dev:desktop` 后在渲染地址末尾加 `#ui` 访问），生产构建自动排除                                                                                                                                                                                      |
| 主题策略   | 所有阶段同步完成浅色、深色与跟随系统三种外观，首帧无闪白，保持图片/视频/第三方网页原始配色                                                                                                                                                                                              |

## 3. 分阶段实施总览

| 阶段     | 核心内容                            | 状态               | 目标验收                                                               |
| -------- | ----------------------------------- | ------------------ | ---------------------------------------------------------------------- |
| Phase 1  | 设计系统、主题基础与样式模块化      | ✅ 已完成          | 明暗 37 色与对比度基线通过自动化测试                                   |
| Phase 2  | 公共组件体系与双主题组件预览页      | ✅ 已完成          | 全部基础组件可在 `#ui` 独立操作与验收                                  |
| Phase 3  | Electron 窗口、顶栏、侧边栏、工作区 | ✅ 已完成          | 整体工作台对齐 `reading-*.png` 样张                                    |
| Phase 4  | 文档阅读器、编辑器、属性与迷你目录  | ✅ 已完成          | 读写骨架一致、切模保锚点、消除内联样式                                 |
| Phase 5  | 设置窗口与采集弹窗                  | ✅ 已完成          | 分组卡片、搜索、草稿保护与窄屏适配完成                                 |
| Phase 6  | 视频任务、剪藏任务与异常状态视图    | ✅ 已完成          | 全业务状态对齐反馈色对与公共组件                                       |
| Phase 7  | 微交互、快捷键、跨平台与全局验收    | ✅ 已完成          | 通过 [visual-spec.md#交付验收](./visual-spec.md#交付验收) 自动化项检查 |
| Phase 8  | 工作区交互修复与预览打磨            | 待实机验收         | 保存失败可重试，导航和阅读位置可恢复，窄窗口保留主要操作               |
| Phase 9  | 图标、浮层和信息层级统一            | macOS 部分实机验收 | 菜单跨区保持、元信息预览、搜索行距和设置窗口稳定                       |
| Phase 10 | 右栏容器、详情与分栏拖动            | macOS 部分实机验收 | 画布对齐、整条间隙可拖动、详情折叠与键盘操作                           |
| 迁移 1.5 | 登录、云端保存与剪藏                | macOS 部分实机验收 | 账号隔离、未保存草稿、镜像警告、冲突与回收站                           |
| 迁移 2.1 | 设备管理、人工接管与媒体补抓        | macOS 部分实机验收 | 接单顺位、移除确认、防休眠、静默等待、限时接管与媒体缺失提示           |
| 迁移 2.2 | 云端视频任务与积分                  | macOS 部分实机验收 | 分档显示进度、预估、预留、已消耗和中止，避免误用网页重试               |
| 全新安装 | 登录页和 Markdown 文件交换          | macOS 部分实机验收 | 独立登录、旧入口移除、跨账号手动导入导出、重启后可读                   |

## 4. 各阶段详细任务与验收

### Phase 1：设计系统与主题基础（✅ 已完成）

- **已交付**：
  - [docs/visual-spec.md](./visual-spec.md) 及 5 张对照样张（`docs/visual-spec/*.png`）。
  - `apps/desktop/src/renderer/src/styles/tokens.css`（37 个语义色、阴影、字体、间距、圆角、密度与动效变量）与 `foundations.css`（全局重置、选区、焦点环、减少动态效果）。
  - 拆分原 2000 行 `styles.css` 为 8 个领域样式文件：`navigation.css`、`workspace.css`、`overlays.css`、`tasks.css`、`editor.css`、`editor-menus.css`、`rich-text.css`、`settings.css`。
  - `apps/desktop/src/renderer/src/appearance/{preferences.ts,bootstrap.ts,preferences.test.ts}`（首帧前同步主题/密度/字号/行高/减少动态效果并监听系统变化与跨窗口 `storage` 事件）。
  - `apps/desktop/src/main/show-app-window.ts`（等待 `ready-to-show` + `dom-ready` 后再展示窗口，避免启动闪白）。
  - `apps/desktop/src/main/renderer-styles.test.ts`（校验 `tokens.css` 与 `docs/visual-spec.md` 色表一致及明暗对比度基线）。
  - `apps/desktop/src/renderer/browser-chrome/` 与 `apps/desktop/src/main/browser/browser-tab-service.ts` 初步主题联动。

### Phase 2：公共组件体系与组件预览页（✅ 已完成）

- **已交付**：
  - `apps/desktop/src/renderer/src/components/ui/`：`Controls.tsx`、`Controls.module.css`、`Dialog.tsx`、`DropdownMenu.tsx`、`Popover.tsx`、`Tooltip.tsx`、`Overlays.module.css`、`floating.ts`、`index.ts`、`interaction.test.tsx`。
  - 导出组件：`Button`、`IconButton`、`Input`、`TextArea`、`SegmentedControl`、`Switch`、`Dialog`、`DropdownMenu`（含 `MenuAction`）、`Popover`、`Tooltip`。
  - 开发态预览页：`apps/desktop/src/renderer/src/dev/{ComponentGallery.tsx,ComponentGallery.module.css}`（`#ui` 入口，生产构建不包含）。
  - `HeaderBar`（`HeaderBar.tsx` + `HeaderBar.module.css`）：接入 `DropdownMenu` 与删除确认 `Dialog`。
  - `CaptureModal`（`CaptureModal.tsx` + `CaptureModal.module.css`）：接入 `Dialog`、`SegmentedControl` 与按网页/视频分组失败保留重试。
  - `Sidebar.tsx`：接入 `Button`、`IconButton`、`SegmentedControl`，支持 `all` / `article_clip` / `note` / `video_note` 四类筛选并与文档计数一致。

### Phase 3：Electron 窗口、顶栏、侧边栏与工作区（✅ 已完成）

- **已交付**：
  - `apps/desktop/src/main/index.ts`：macOS 启用 `hiddenInset` 一体化标题栏与交通灯安全位置、设定 `minWidth: 720` / `minHeight: 520` 与按 `nativeTheme` 匹配的 `backgroundColor` 防首帧闪白。
  - `apps/desktop/src/renderer/src/appearance/{preferences.ts,workspace-layout.ts,workspace-layout.test.ts}` 与 `hooks/{useWorkspaceLayout.ts,useDocHistory.ts}`：本机持久化左右栏宽度与展开状态、窄屏正文 `< 560px` 先覆盖右栏再自动收起左栏、窗口恢复自动还原、`hoverPreview` 外观开关（同步加入 `AppearanceSettings.tsx`）。
  - `apps/desktop/src/renderer/src/components/{HeaderBar.tsx,HeaderBar.module.css,ResizeHandle.tsx,ResizeHandle.module.css,QuickSearchModal.tsx,QuickSearchModal.module.css}`：一体化 44px 顶栏（左侧折叠/前进/后退/搜索簇与侧栏对齐，移除正常态重复同步徽章，支持拖拽区与 macOS 交通灯安全区）、无障碍拖拽调宽手柄（支持键盘微调与双击复位）、`⌘K` / `Ctrl+K` 全局搜索弹窗（不打断阅读与编辑现场）。
  - `apps/desktop/src/renderer/src/components/{Sidebar.tsx,Sidebar.module.css,SidebarDocRow.tsx,SidebarDocRow.module.css,SidebarContextMenu.tsx}` 与 `utils/{doc-time.ts,doc-time.test.ts,platform.ts}`：全宽采集按钮、4 类纵向分类与真实计数、活跃任务置顶、按「今天 / 昨天 / 过去 7 天 / 更早」分组、固定 `56px` 尾区悬停原位操作、400ms 文档悬停预览卡片、右键菜单、选中 A 悬停/操作 B 严格隔离、极简底栏与同步异常主动条。
  - `apps/desktop/src/renderer/src/App.tsx`、`styles/{navigation.css,workspace.css,overlays.css}`、`RightOutlinePanel.tsx`：单顶栏纵向壳层、全局快捷键（`⌘K` / `Ctrl+K`、`⇧⌘N` / `Ctrl+Shift+N`）与覆盖模式抽屉支持。
  - `apps/desktop/src/renderer/src/components/SidebarWorkspace.test.tsx` 覆盖时间分组、分类计数、行隔离与全局搜索键盘操作。

### Phase 4：文档阅读器、编辑器、属性与迷你目录（✅ 已完成）

- **已交付**：
  - `apps/desktop/src/renderer/src/hooks/useReadingContinuity.ts`：集中管理按文档记忆滚动位置与视频播放进度（返回不自动播放）、切模/源码/宽屏/主题段落锚点恢复、当前章节高亮追踪与标题文本框自动增高。
  - `apps/desktop/src/renderer/src/components/{DocumentPropertiesCard.tsx,DocumentPropertiesCard.module.css}`：精简为轻量单行元信息区（更新时间、阅读时长、来源域名外链、作者与可编辑标签，含输入法 `isComposing` 保护；`video_note` 保留风格切换与重新生成入口）。
  - `apps/desktop/src/renderer/src/components/{RightOutlinePanel.tsx,RightOutlinePanel.module.css}`：全面迁至 CSS Module 与 `components/ui`，承接完整文档属性、来源复制、同步版本、镜像状态、默认折叠的附件清单与采集诊断记录，并高亮当前章节。
  - `apps/desktop/src/renderer/src/components/{MiniToc.tsx,MiniToc.module.css}`：单一键盘停靠点触发器、当前章节加长指示线、密集目录抽样与完整可滚动大纲浮层（方向键 / Enter / Esc）。
  - `apps/desktop/src/renderer/src/components/{DocumentCanvas.tsx,DocumentCanvas.module.css}` 与 `components/editor/{EditorPanel.tsx,EditorPanel.module.css}`：读写共享固定骨架（可换行标题 → 轻量元信息行 → 正文），保存失败持续提示保留草稿与重试，清除内联样式。
  - `components/reader/ReaderCodeBlock.tsx`、`components/editor/{CodeBlockView.tsx,MermaidPreview.tsx,EditorBubbleMenu.tsx}` 与 `styles/{foundations.css,workspace.css,editor.css,editor-menus.css}`：代码块复制 1.2s 对勾与读屏播报、Mermaid 重绘保原图不闪空、气泡菜单补全 `aria-label` 与 `Esc` 取消、表格表头 `subtle` 与引用线收敛。
  - `apps/desktop/src/renderer/src/components/DocumentPhase4.test.tsx` 覆盖骨架顺序、标签 IME 保护、右栏属性、迷你目录键盘交互与代码复制播报。

### Phase 5：设置窗口与采集弹窗（✅ 已完成）

- **已交付**：
  - `SettingsPage.tsx` / `SettingsPage.module.css`：左侧导航分「偏好设置 / 采集与存储 / 系统」三组 + 底部账号入口、胶囊设置搜索（按标题/说明/关键词匹配与无结果提示）、常规/复杂弹窗目标尺寸切换（`880×660` / `960×700`）、`< 680px` 窄屏两层展示与返回入口。
  - `settings-draft.ts` 与 `hooks/useRegisterSettingsGuard.ts`：未保存草稿守卫（切换分类、关闭、Esc 时弹出「保存更改 / 放弃更改 / 继续编辑」确认弹窗）。
  - `SettingsShared.module.css`：统一分组卡片、1px 内缩分割线、表单网格（`@container < 480px` 单列降级）与语义反馈条，全部清除废弃变量与内联样式。
  - 统一改造 7 个设置子模块：`AccountSettingsSection.tsx`、`SavedAuthProfilesList.tsx`、`MirrorSettingsTab.tsx`、`BrowserSettingsSection.tsx`、`VideoSettingsSection.tsx`、`AiProvidersSettingsSection.tsx`、`ToolchainSettingsSection.tsx`，接入 `components/ui`（`Button`、`IconButton`、`Switch`、`SegmentedControl`）。
  - `AppearanceSettings.tsx` / `AppearanceSettings.module.css`（主题三卡、`< 480px` 单列、`hoverPreview` 开关）与 `CaptureModal.tsx`（分组失败保留重试）。
  - `SettingsPhase5.test.tsx` 覆盖三分组导航、设置搜索与草稿保护三分支。

### Phase 6：视频任务、剪藏任务与异常状态视图（✅ 已完成）

- **已交付**：
  - `TaskView.module.css`、`ClipTaskView.tsx`、`VideoJobView.tsx`：统一任务详情卡片、语义状态胶囊（`running` / `waiting` / `failed` / `queued`）、自适应 4/5 步步骤条、来源栏、折叠步骤轨迹与 `components/ui` 操作按钮，消除全部内联样式与废弃变量。
  - `SidebarVideoJobs.module.css`、`SidebarVideoJobs.tsx`：改用 CSS Module 与 `IconButton size="small"`（可读 `label`），失败任务常显重试/移除且不冒泡选中。
  - `MarkdownImage.tsx`、`MarkdownMedia.tsx`、`styles/tasks.css`：清除缺图占位内联样式，按语义区分 `needs_confirm`（`warning`）与 `failed`（`danger`）媒体状态徽章。
  - `TasksPhase6.test.tsx` 覆盖 `ClipTaskView` 等待/失败/重试、`SidebarVideoJobs` 防冒泡操作与 `MarkdownImage` 缺图重试恢复。

### Phase 7：微交互、快捷键、跨平台与全局验收（✅ 已完成）

- **已交付**：
  - `apps/desktop/src/renderer/browser-chrome/{index.html,chrome.js}`：标签关闭按钮仅在当前标签 / 悬停 / 键盘聚焦时显示（零跳动）、禁用按钮改用实色 `--disabled` / `--subtle`、补齐按钮 `aria-label`、地址栏回车增加 `isComposing` 保护。
  - `hooks/useWorkspaceEffects.ts` 与 `App.tsx`：补齐后退（`⌘[` / `Alt+←`）、前进（`⌘]` / `Alt+→`）与设置（`⌘,` / `Ctrl+,`）全局快捷键；清除 `App.tsx` 加载占位与 `toast-banner` 残余内联样式。
  - `styles/tokens.css`：移除废弃兼容别名 `--bg`、`--border`、`--surface-hover`（37 个语义色定义保持原样）。
  - `main/renderer-styles.test.ts`：新增防回退测试，禁止 `renderer/src` 出现废弃别名与 `backdrop-filter`。
- **待实机人工核对**：
  - macOS / Windows 冷启动三种主题偏好、交通灯与原生窗控、拖拽调宽手感、长文切模/源码/宽屏/主题滚动锚点恢复、`900×640` / `1200×780` / `1440×900` 与 `125%` / `200%` 缩放、读屏与减少动态效果。
  - `@clipopo/server#test` 与全仓 `pnpm check` 已在后续提交 `705ca9e`（补齐 COS 发布环境变量断言）及 `4694327` 中全量通过。

### Phase 8 工作区交互修复与预览打磨（预览内容与尺寸已由 Phase 9 更新）

- 镜像配置收到保存成功结果后才允许离开。保存失败时保留目录草稿，可原地修正并重试。编辑器保存失败时不消耗前进或后退历史。
- 搜索先用当前输入匹配本地标题、标签和网址，再用全文检索结果更新列表。同步失败时保留错误和重试入口，不再同时显示已同步。按文档 ID 重新挂载阅读区时，在绘制前恢复滚动位置。
- 侧栏悬停 400 ms 后按需读取非当前文档，仅在该行缓存摘要，文档更新后失效。两侧空间不足时预览改在行的上方或下方显示。迷你目录和文档预览使用独立浮层，预留 150 ms 跨越间隙。目录显示章节、序号和可用的首段摘录，方向键切换，Esc 关闭。
- 有文档时，窗口宽度低于 640 CSS px 会将前进和搜索收进更多菜单，保留后退、标题和编辑入口。恢复窗口宽度后还原原布局。
- 实机验收以 1200 × 780 为基准，同时检查 900 × 640、1440 × 900 和 125% / 200% 缩放。逐项核对明暗与跟随系统、长标题与更新入口、侧栏最后一行的预览边界、长文目录滚动与焦点归还、减少动态效果和原生窗控。自动化覆盖操作状态，尚未核对像素效果。

### Phase 9 桌面端图标、菜单与双主题布局

- 以本阶段规范为准。全部设置分类使用同一 900 × 660 外壳与 620 内容列，左导航和正文独立滚动。选中的主题或预设同时显示蓝框和对勾。普通焦点使用中性色，侧栏开关通过图形填充表达状态。
- Phosphor 图标统一入口与语义。工作区两侧不重复画边界，文档属性平铺，诊断按需展开。搜索展示两行结果，标准窗口内最多七项完整可见。
- `SidebarDocRow` 与 `SidebarTaskRow` 共用预览和行尾样式。预览直接消费列表数据，取消 Phase 8 的悬停正文请求。任务队列与阶段保留可读文案和图标。Radix 负责菜单定位、键盘和浮层生命周期。
- 实机复查时，在阅读 A 时通过 B 的更多按钮打开菜单，移入菜单再按 Esc，确认仍阅读 A。用 Tab 查看 B 的预览，确认无正文和空行。切换外观和视频与采集，检查标题、卡片左沿与关闭按钮是否固定。

### Phase 10 右栏的独立画布和分组详情

- 主画布与右栏共用底色、轮廓、圆角和上下边距。右栏内部保持单层，用 Radix Accordion 组织目录、文档信息、存储、附件和采集记录。没有标题时直接展示文档信息。仅点击分组标题切换展开状态。
- 右侧 8px 间隙全高可拖动，短手柄位于间隙中央。计算最大宽度时扣除外边距和间隙，为主画布保留 560px。用双击、方向键与 Home / End 检查宽度边界，窄窗覆盖模式无拖动柄。
- 复查无标题的剪藏与多级目录的视频笔记。确认来源域名可以打开、完整地址可以复制，切换外观后折叠状态保留。键盘打开面板时焦点落在首个分组，在面板内按 Esc 返回顶栏入口。

## 5. 交接记录（Handoff Log）

每次完成阶段或重要子任务后，在此表顶部或末尾追加记录，写明提交哈希、实际执行的验证与尚未实机核对的事项。

| 日期       | 阶段 / 范围                                                                             | Commit    | 已验证项                                                                                                                                                                                                                                                                                                                                       | 待实机核对 / 备注                                                                                                                                                               |
| ---------- | --------------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-27 | Phase 1（设计系统与主题基础）+ Phase 2（公共组件体系与 `#ui` 预览页）                   | `ea3ef47` | `pre-commit`（`eslint` + `prettier`）通过；`pnpm --filter @clipopo/desktop test` 全绿（61 文件 / 291 用例，含 `renderer-styles.test.ts`、`preferences.test.ts`、`interaction.test.tsx`、`AppearanceSettings.test.tsx`）                                                                                                                        | 本地 PostgreSQL 未启动，`@clipopo/server#test` 未跑；Electron 实机双主题启动、`#ui` 交互、Windows 缩放与读屏待 Phase 7 统一核对                                                 |
| 2026-12-27 | 治理与交接文档（`ui-roadmap` / `ui-anti-patterns` / `ui-implementation`）               | `607fb74` | `prettier`、`pnpm format:check`、`pnpm lint`、`pnpm typecheck`、`@clipopo/desktop` 单测全绿                                                                                                                                                                                                                                                    | 文档提交，未改动业务代码                                                                                                                                                        |
| 2026-12-27 | Phase 3（Electron 窗口、44px 顶栏、侧边栏、全局搜索与工作区壳层）                       | `95bfb40` | `pnpm format:check`、`pnpm --filter @clipopo/desktop lint`、`typecheck`、`test`（64 文件 / 297 用例）、`build` 全绿                                                                                                                                                                                                                            | 待 Electron 实机核对：macOS 交通灯与拖拽区对齐、拖拽调宽手感、悬停预览定位、Windows 窗控与 125%/200% 缩放                                                                       |
| 2026-12-27 | Phase 4（文档阅读器、编辑器、轻量元信息行、右栏属性与迷你目录）                         | `82c1e1e` | `pnpm format:check`、`pnpm --filter @clipopo/desktop lint`、`typecheck`、`test`（65 文件 / 301 用例）、`build` 全绿                                                                                                                                                                                                                            | 待 Electron 实机核对：长文切模/源码/宽屏/主题滚动锚点恢复、Mermaid 重绘稳定性、视频进度恢复（不自动播放）                                                                       |
| 2026-12-28 | Phase 5（设置三分组导航、搜索、草稿保护与 7 个子模块重构）                              | `768042f` | `pnpm format:check`、`pnpm --filter @clipopo/desktop lint`、`typecheck`、`test`（66 文件 / 302 用例）、`build` 全绿                                                                                                                                                                                                                            | 待 Electron 实机核对：设置弹窗双主题视觉、`< 480px` 单列与 `< 680px` 两层切换                                                                                                   |
| 2026-12-28 | Phase 6（任务视图、侧栏视频任务行与媒体/缺图状态统一）                                  | `bd5a920` | `pnpm format:check`、`pnpm --filter @clipopo/desktop lint`、`typecheck`、`test`（67 文件 / 305 用例）、`build` 全绿                                                                                                                                                                                                                            | 待 Electron 实机核对：采集验证/失败/重试、缺图占位与媒体归档双主题视觉                                                                                                          |
| 2026-12-28 | Phase 7（内置浏览器顶栏、快捷键、清理废弃别名与防回退测试）                             | `59c14b3` | 全仓 `format:check`、`lint`、`typecheck`、6 个非 PG 包单测、`@clipopo/desktop build` 全绿；随后于 `705ca9e` 补齐 COS 环境变量断言并通过 `@clipopo/server#test`                                                                                                                                                                                 | 实机验收清单见上                                                                                                                                                                |
| 2026-12-28 | Phase 8（保存、导航、搜索、同步、预览、窄窗口）                                         | `4694327` | 本机全量 `pnpm check`（12/12，含 `@clipopo/desktop`、`@clipopo/server` PostgreSQL 集成测试）通过，覆盖失败重试、键盘操作及 450 CSS px 布局切换                                                                                                                                                                                                 | Electron 双主题与缩放待实机验收。                                                                                                                                               |
| 2026-12-28 | 体验优化（已落库文档分层重新解析、降级主动修复条与统一重解析弹窗）                      | `270fd7b` | 全仓 `pnpm check`（`format:check`、`lint` 12/12、`typecheck` 12/12、全包单测含 `@clipopo/desktop` 72 文件 / 330 用例与 `@clipopo/server` 8 文件 / 32 用例）及 `@clipopo/desktop build` 全部通过（含 `renderer-styles.test.ts` 色表/对比度防回退与重解析回归测试）                                                                              | 待 Electron 实机核对：浅/深主题与系统切换下 `ReparseModal`、`DocumentReparseBanner` 视觉细节，内置浏览器补登录后一键原地刷新闭环，编辑态防冲突切换，以及窄屏与 125%/200% 缩放。 |
| 2026-12-28 | 体验优化（内置默认百炼 BYOK 配置、本机混填自愈与 DashScope 403 权限预检）               | `f599706` | 全仓 `pnpm check`（`format:check`、`lint` 12/12、`typecheck` 12/12、全包单测含 `@clipopo/desktop` 72 文件 / 332 用例与 `@clipopo/server` 8 文件 / 32 用例）及 `@clipopo/desktop build` 全部通过，覆盖内置默认密钥隔离、混填自愈与 DashScope 403 模型权限预检                                                                                   | 待 Electron 实机核对：「AI 与转写」内置默认密钥状态展示、替换自有密钥、清除密钥与一键「恢复默认」交互。                                                                         |
| 2026-12-28 | Phase 9（图标、菜单、侧栏、搜索、信息栏与设置）                                         | `41cf997` | 本机全量 `pnpm check`（12/12，含 `@clipopo/desktop` 72 文件 / 333 用例与 `@clipopo/server` PostgreSQL 集成测试）及桌面端生产构建通过。macOS Electron 双主题截图检查，1200 × 780 下核对菜单、文档预览、搜索、外观与视频窗口，切换全部设置页，确认方向键与 Esc 焦点恢复                                                                          | 仍需 Windows、125% / 200% 缩放、系统外观实时切换、运行中任务与编辑器的实机检查。                                                                                                |
| 2026-12-28 | Phase 10（右栏画布与详情）                                                              | `working` | 全仓 `pnpm check` 通过，桌面端 75 文件 / 349 用例，生产构建通过。macOS Electron 1200 × 780 明暗截图，实测拖动至 240 和 360、双击恢复 280、方向键调宽、折叠与 Esc 焦点恢复。放大至窄窗覆盖后还原停靠，主题切换保留展开状态。                                                                                                                    | 待核对 Windows、系统实时换色及精确 125% / 200% 比例。                                                                                                                           |
| 2026-12-28 | 自动更新进度与同盘预暂存（`ProgressRing` + `HeaderUpdateControl`）                      | `63049f2` | 全仓 `pnpm check`（12/12，含 `@clipopo/desktop` 77 文件 / 362 用例与 `renderer-styles.test.ts`）与 `@clipopo/desktop build` 通过                                                                                                                                                                                                               | 待实机核对：Windows/macOS 双主题顶栏下载圆环、减少动态效果、跨盘 `v0.1.x` 更新准备进度与 <1s 瞬切重启、125%/200% 缩放。                                                         |
| 2026-12-29 | 「视频与采集」默认配置（`full_archive` + `720p`）与 YouTube 错误透传合规提示            | `working` | 全仓 `pnpm check`（`format:check`、`lint` 12/12、`typecheck` 12/12、`test` 12/12，含 `@clipopo/desktop` 78 文件 / 367 用例与 `@clipopo/server` 8 文件 / 33 用例）通过，覆盖 `VideoSettingsSection` 默认态单测、`formatYtDlpError` 合规提示与 `clip-cookies` 域族导出                                                                           | 待实机核对：新配置下「视频与采集」双主题界面（`完整归档` 默认蓝框/角标、`720p（推荐 · 省空间）`、`8080` 占位符）及系统外观切换与 125%/200% 缩放表现。                           |
| 2026-12-30 | Phase 1.5.1（设置页「同步与镜像」新增标准 Markdown 导入导出与旧本地数据导出后清空确认） | `979af01` | 全仓 `pnpm build` 与 `pnpm check` 通过，覆盖 `MarkdownTransferSection` 导出、超 3 层目录归并提示与旧本地数据导出校验后二次确认弹窗交互及 `renderer-styles.test.ts` 双主题对比度防回退                                                                                                                                                          | 待 Electron 实机核对：浅/深主题与系统切换下「Markdown 导入与导出」与旧数据迁移确认弹窗视觉、键盘焦点归还及 125%/200% 缩放。                                                     |
| 2026-12-30 | Phase 1.5.2（目录树、回收站、只读提示和草稿冲突）                                       | `2358700` | macOS Electron 连本地 PostgreSQL，实测 1440 × 900、1200 × 780 和 900 × 640，模拟系统明暗变化、125% 与 200% 缩放。验证 Enter 打开目录、Esc 归还焦点、移动到根目录、新建移入、回收站恢复、断网只读、冲突覆盖及回退。                                                                                                                             | 待 Windows、系统设置中真实切换主题、屏幕阅读器和播放中换肤复核。                                                                                                                |
| 2026-12-30 | Phase 1.5.3（网页任务与已收藏选项）                                                     | `1a6973c` | macOS Electron 联调本地 PostgreSQL、CloudRunner 与 Chromium 测试网页。验证任务排队、带图正文、超时失败、Enter 打开原文、重抓保留目录标签、另存新篇、浅色与深色、1200 × 780 和 900 × 640 下 200% 缩放。自动化用例覆盖多链接局部失败及切换账号。                                                                                                 | 待 Windows、系统实际换肤和真实公开站点验收。                                                                                                                                    |
| 2026-12-30 | Phase 1.5.4（登录与注册、旧数据备份、镜像和视频采集设置）                               | `a5d665c` | macOS Electron 连接隔离 PostgreSQL。实测键盘切换登录与注册、选择已有账号、跨账号隔离、备份清空后导入两篇、四层归并、镜像警告和采集配置。回归新建与冲突另存、覆盖回退、目录移动、删除恢复、离线只读及网页重抓。覆盖 1440 × 900、1200 × 780 和 900 × 640，浅深色、模拟系统换肤、125% / 200% 缩放和 Esc 焦点归还。                                | 待 Windows、系统设置真实换色、读屏和播放中换肤复核。网页使用受控测试样本，公开站点留到 1.6。                                                                                    |
| 2026-12-30 | Phase 2.1（我的设备与接单顺位、等待人工验证与继续采集）                                 | `04ecb34` | macOS 双客户端连接本地 PostgreSQL 和 CloudRunner。验证改名、调序、接单开关、防休眠设置、移除、静默等待和主动接管。公众号文章接力保存 12/12 张图。覆盖模拟系统明暗变化、切换时保留草稿、减少动态效果、键盘 Enter 和 Esc 焦点归还、830 × 620 下 125% 和 1280 × 900 下 200% 缩放。                                                                | 待 Windows、系统实际换肤、读屏、两台实体电脑休眠接力和真实站点交互验证。                                                                                                        |
| 2026-12-30 | Phase 2.1（实况图补抓和重新采集提示）                                                   | `working` | macOS Electron 使用隔离账号和测试文件。实测缺地址、封面失败、补抓成功后原位播放和保留批注。核对 1440 × 900、1200 × 780、900 × 640、125% 与 200% 缩放、模拟系统浅深色切换和减少动态效果、Enter 打开、方向键切换解析方式、Esc 归还焦点。                                                                                                         | 待 Windows、系统实际换色、读屏和公开站点登录后补抓复核。                                                                                                                        |
| 2026-12-31 | Phase 2.2（云端任务与积分）                                                             | `a4c9286` | macOS Electron 用 Enter 打开任务，Tab 选中止，Enter 确认。模拟系统明暗变化和减少动态效果。1440 × 900、1200 × 780、900 × 640（125%）、1280 × 900（200%）无横向溢出。积分与说明对比度浅色 9.14∶1、6.10∶1，深色 10.28∶1、8.32∶1。模拟器测双主题和 iPad 横竖屏。安卓真机、iPad 模拟器测中止和重启后积分。                                          | 待 Windows、macOS 系统实际换色、读屏、iPad 真机以及真实模型联调。                                                                                                               |
| 2026-12-31 | 全新安装与 Markdown 文件交换                                                            | `working` | macOS Electron 使用临时目录、新 PostgreSQL 与测试账号。实测注册、跨账号手动导入导出、重启后导出、阅读页与设置页明暗切换。文件选择器由脚本返回临时路径。模拟系统换色和减少动态效果，1200 × 780、900 × 640（125%）、1440 × 900（200%）无页面横向溢出。Tab 依次到达导出、导入文件夹、导入文件，Esc 归还设置按钮焦点。Apple 芯片打包启动检查通过。 | 待 Windows、系统实际换色、读屏和原生文件选择器人工验收。                                                                                                                        |
| 2026-12-31 | Phase 2.1 验证关页提醒与原任务复用                                                      | `working` | 编译后的渲染层与隔离 IPC 验证受限文档「查看任务」、覆盖后回到原任务、关页后只显示一组操作、保留当前文档与焦点、到期隐藏。覆盖系统明暗切换、减少动态效果、Tab 与 Enter、900 × 640 至 1440 × 900、100% 至 200% CSS 缩放。提醒文字亮暗对比度为 6.08 和 7.61。                                                                                     | Android 分享的 V2EX 第 2 条已实测关页提示、确认继续和原任务更新。Windows 系统缩放和读屏待测。                                                                                   |
