# Clipopo 桌面端前端实施与交接指南

本文面向接手 `apps/desktop` 渲染层与窗口层开发的开发者及 AI Agent，提供设计系统代码地图、可复用组件清单、标准开发流程、验证命令与跨会话交接模板。

## 1. 必读文档顺序

1. [AGENTS.md](../AGENTS.md) — 全仓边界、硬约束与验证门禁
2. [docs/visual-spec.md](./visual-spec.md) — 颜色、排版、间距、阴影、动效、交互与交付验收标准
3. [docs/ui-roadmap.md](./ui-roadmap.md) — 当前处于哪个阶段、哪些可改、哪些留待后续阶段
4. [docs/ui-anti-patterns.md](./ui-anti-patterns.md) — 严禁触碰的视觉与交互反模式
5. 本文 — 代码在哪、有哪些现成组件、怎么改、怎么验、怎么交接

## 2. 设计系统代码地图

所有路径均相对于仓库根目录：

| 职责               | 实际路径                                                                                                       | 说明                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 设计变量与双主题   | `apps/desktop/src/renderer/src/styles/tokens.css`                                                              | 37 个语义色（`light-dark()`）、阴影、字体、间距、圆角、行高密度与动效；`--bg`/`--border`/`--surface-hover` 为旧代码兼容别名，新代码禁用 |
| 全局基础样式       | `apps/desktop/src/renderer/src/styles/foundations.css`                                                         | 盒模型、背景/文字/字体、`::selection`、`:focus-visible` 焦点环、`prefers-reduced-motion` 与 `data-reduce-motion`                        |
| 领域样式分片       | `apps/desktop/src/renderer/src/styles/{navigation,workspace,overlays,tasks,editor,editor-menus,rich-text}.css` | 由 `apps/desktop/src/renderer/src/styles.css` 统一 `@import`；后续逐步将组件私有样式迁至 `*.module.css`                                 |
| 外观偏好与首帧注入 | `apps/desktop/src/renderer/src/appearance/{preferences.ts,bootstrap.ts,preferences.test.ts}`                   | 本机存储键 `clipopo.appearance.v1`，在 React 挂载前应用主题/密度/字号/行高/减少动态效果，并监听系统外观与跨窗口变化                     |
| 启动防闪白         | `apps/desktop/src/main/show-app-window.ts`                                                                     | 等待窗口 `ready-to-show` 与 `dom-ready` 后再 `window.show()`                                                                            |
| 内置浏览器工具栏   | `apps/desktop/src/renderer/browser-chrome/{index.html,chrome.js}`                                              | 独立 renderer 入口，主题随主窗口同步，网页内容保持自身配色                                                                              |
| 对比度自动化回归   | `apps/desktop/src/main/renderer-styles.test.ts`                                                                | 严格比对 `tokens.css` 与 `docs/visual-spec.md` 的 37 个色值，并校验 WCAG 文本 ≥ 4.5:1、控件/焦点 ≥ 3:1                                  |
| 双主题组件预览页   | `apps/desktop/src/renderer/src/dev/{ComponentGallery.tsx,ComponentGallery.module.css}`                         | 仅开发态可用：运行 `pnpm dev:desktop`，在渲染页 URL 末尾加 `#ui` 查看；生产构建不包含                                                   |

## 3. 可复用公共组件清单

统一从 `apps/desktop/src/renderer/src/components/ui/index.ts` 导入（样式位于同目录 `Controls.module.css` 与 `Overlays.module.css`，定位逻辑位于 `floating.ts`，交互测试位于 `interaction.test.tsx`）。

| 组件 / 类型                      | 关键 Props                                                                               | 交互与无障碍特性                                                                                       | 适用场景                                        |
| -------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| `Button`                         | `variant`: `'primary' \| 'secondary' \| 'ghost' \| 'danger'`、`icon`、`busy`、`disabled` | `busy` 保留宽度并显示加载图标、禁用重复提交；默认 `type="button"`                                      | 主确认（`solid`）、次要操作、幽灵按钮、危险操作 |
| `IconButton`                     | `label`（必填）、`icon`、`size`: `'small' \| 'normal' \| 'large'`、`shortcut`、`panel`   | 自动设置 `aria-label`；非禁用且未展开菜单时内置 `Tooltip`                                              | 工具栏、弹窗关闭、行内快捷操作等纯图标按钮      |
| `Input`                          | `label`（必填）、`hint`、`error`、其余原生 `<input>` props                               | 自动生成 `id` / `aria-invalid` / `aria-describedby`；错误带图标与 `role="alert"`                       | 单行表单输入                                    |
| `TextArea`                       | `label`（必填）、`hint`、`error`、其余原生 `<textarea>` props                            | 同 `Input`，最小高适合多行编辑                                                                         | 批量链接输入、摘要与备注                        |
| `SegmentedControl`               | `label`、`options`（`[key, title][]`）、`value`、`onChange`、`disabled`、`stretch`       | 原生 `radio` + `role="radiogroup"`，天然支持方向键切换；浅色选段用 `surface`，深色用 `pressed`         | 2–4 个互斥短选项（密度、阅读宽度、分类筛选等）  |
| `Switch`                         | `label`、`checked`、`onChange`、`disabled`                                               | `role="switch"` + `aria-checked`，开启用 `accent-fill` / `on-accent`，关闭用 `strong` / `surface`      | 二元即时开关                                    |
| `Dialog`                         | `label`、`onClose`、`toast`、`layout`: `'default' \| 'settings'`                         | 基于原生 `<dialog>` + `showModal()`；支持 `[data-initial-focus]`、遮罩点击、`Esc` 拦截与关闭后焦点归还 | 采集弹窗、删除确认弹窗、设置主窗口              |
| `Accordion` / `AccordionSection` | `type`、`defaultValue`，分组传 `value`、`title`、可选 `meta`、`action`、`divider`        | Radix Accordion，方向键切换分组焦点，Enter 或空格展开。操作按钮与标题并列，避免按钮嵌套                | 右栏目录、文档信息、附件和采集记录              |
| `DropdownMenu`                   | `label`、`groups`、`icon`、`side`、`onOpenChange`                                        | Radix Dropdown Menu，方向键跳过禁用项，Esc 恢复焦点。弹窗内挂到当前 dialog                             | 顶栏向下，文档行传 `side="right"`               |
| `ContextMenu`                    | `label`、`groups`、`onOpenChange`、单个可转发 ref 的子节点                               | Radix Context Menu，与更多菜单共享分组和动作                                                           | 文档行右键菜单                                  |
| `Popover`                        | `label`、`trigger`、`children(close)`                                                    | HTML Popover API，边界翻转，失焦、外部点击、滚动或 Esc 关闭                                            | 非模态信息面板                                  |
| `Tooltip`                        | `label`、`shortcut`                                                                      | 停留 `500ms` 或键盘 `:focus-visible` 时展示；拖动/滚动/按下/`Esc` 立即收起                             | 纯图标按钮功能名与快捷键提示                    |
| `ProgressRing`                   | `value`（`0..100 \| null`）、`size`、`strokeWidth`、`tone`: `'accent' \| 'on-accent'`    | 纯 SVG 圆环进度，支持确定百分比与不定态轻旋转，响应减少动态效果                                        | 顶栏更新下载、校验/解压与安装准备进度           |

图标从 `@phosphor-icons/react` 导入带 `Icon` 后缀的组件，文档类型共用 `components/document-kind.ts`。菜单和折叠分组复用 Radix 原语，间距和分组参考 shadcn/ui，用项目的 CSS Modules 与主题变量实现。全局搜索保留 `QuickSearchModal` 的本地与全文检索。设置分页共用 `SettingsPage` 外壳，不按分类切换尺寸。

文档与任务行均使用 `useSidebarPreview`，提供图标、读屏标签和值。菜单打开时传入阻止预览的状态，行尾按钮始终保留在键盘顺序中。验证时从按钮跨过空隙移入菜单，按 Esc 后检查焦点和当前文档。

## 4. 开发与改造页面的标准流程

1. **确认阶段范围**：在 `docs/ui-roadmap.md` 中确认目标页面所属阶段，不顺手修改跨阶段模块或无关业务契约。
2. **对照样张与禁忌**：查看 `docs/visual-spec/` 对应的浅色/深色样张与 `docs/ui-anti-patterns.md`。
3. **优先复用**：从 `components/ui/index.ts` 导入基础控件，业务组件特有样式放入同级 `ComponentName.module.css`，颜色/间距/圆角/阴影/动效全部引用 `tokens.css` 语义变量。
4. **守住工程边界**：
   - 渲染层禁止导入 `@clipopo/core`、`@clipopo/clip-engine`、`@clipopo/site-specs`、`electron`、`node:*` 或 `src/main/*`。
   - 单源文件不超过 350 个非空行（ESLint 强制约束），复杂视图及时拆分。
   - 不要在 `env.ts` 之外直接读取 `process.env`。
   - 仅当现有 37 个语义色确实无法表达新职责时，才允许新增色值，且**必须同步更新** `docs/visual-spec.md` 色表、`tokens.css` 与 `renderer-styles.test.ts` 对比度检查。
5. **保护用户现场与键盘体验**：所有交互在浅色/深色下分别核对；检查 `isComposing` 避免输入法回车误提交；切换模式/主题/宽屏不丢草稿与滚动锚点。

## 5. 验证与验收命令

```bash
# 快速运行桌面端全部单测（含色表一致性、对比度、外观偏好与 UI 组件交互测试）
pnpm --filter @clipopo/desktop test

# 格式化、Lint、类型检查（无数据库环境推荐）
pnpm format:check && pnpm lint && pnpm typecheck

# 全仓完整门禁（@clipopo/server 集成测试需启动 PostgreSQL，TEST_DATABASE_URL 默认 clipopo_test）
pnpm check

# 启动桌面端开发态（在渲染页地址末尾加 #ui 打开双主题组件预览页）
pnpm dev:desktop
```

完成 UI 改动后，还需对照 [docs/visual-spec.md#交付验收](./visual-spec.md#交付验收) 检查：双主题与跟随系统切换、三档窗口尺寸（`900×640` / `1200×780` / `1440×900`）、`125%` 与 `200%` 缩放、纯键盘操作、常见易错场景及 macOS / Windows 差异，并在汇报中如实列出**已实测项**与**待实机核对项**。

## 6. 进度更新与多 AI 接力提示词

每次完成一个阶段或子任务时：

1. 更新 `docs/ui-roadmap.md` 中对应阶段状态与「交接记录（Handoff Log）」表（日期、范围、commit hash、验证结果与遗留核对项）。
2. 在 `docs/changelog.md` 的 `## Unreleased` → `### 关键变更` 中追加简明记录。

新会话或更换 AI 工具接手时，可直接复制以下提示词：

> 阅读项目 `AGENTS.md`、`docs/visual-spec.md`、`docs/ui-roadmap.md`、`docs/ui-anti-patterns.md` 和 `docs/ui-implementation.md`，检查当前视觉改造进度，继续下一个未完成阶段。严格复用现有设计变量与 `components/ui` 公共组件，保持参考样张的克制视觉气质，不改变现有业务逻辑与契约；同时完成浅色/深色模式适配、测试验证，并更新路线图交接记录与 `docs/changelog.md`。
