# 提案与实施路线图：多模态智能体底座、会话式抓取分流与个人知识工作台

- **日期**: 2026-12-29
- **状态**: 已由 [云控双端、双 Runner 与多模态智能体架构总纲](./cloud-agent-mobile-roadmap.md)（[ADR-0011](../adr/0011-cloud-control-plane-dual-runner-agent-and-mobile.md)）取代

> [!NOTE]
> 本提案基于早期「桌面本地优先 + BYOK 自带密钥」前提编写。现产品已正式转向「服务端统一控制面 + 桌面/云端双 Runner 协同 + 平台托管 Flash/Pro 模型与积分制 + React Native 手机端」架构，请以新总纲 [cloud-agent-mobile-roadmap.md](./cloud-agent-mobile-roadmap.md) 与 [ADR-0011](../adr/0011-cloud-control-plane-dual-runner-agent-and-mobile.md) 为准。

- **关联文档**:
  - [ADR-0003: Capture/Clean Engine & Media Manifest](../adr/0003-capture-clean-engine-and-media-manifest.md)
  - [ADR-0005: Unified SiteSpec & Media Model](../adr/0005-unified-site-spec-and-media-model.md)
  - [ADR-0007: Video Clipping & Local Runner](../adr/0007-video-clipping-and-local-runner.md)
  - [ADR-0008: Clip Flight Recorder & Failure Collection](../adr/0008-clip-flight-recorder-and-failure-collection.md)
  - [ADR-0010: Multimodal Desktop Agent Runtime & Personal Knowledge Workspace](../adr/0010-multimodal-agent-runtime-and-knowledge-workspace.md)
  - [Clipopo 桌面端全局视觉规范](../visual-spec.md) · [桌面端视觉与交互设计禁忌](../ui-anti-patterns.md)

---

## 一、痛点复盘与目标全局架构

### 1.1 当前架构的四个核心断点

以实测的两条小红书分享链接作为基准样本：

- 样本 A（图文 / Live Photo 笔记）：`https://xhslink.com/o/2HEb9GsEErJ` → `302` 跳转包含 `type=normal`，页面内含 10 组 Live Photo（20 份 CAS 附件），应入库为 `article_clip`。
- 样本 B（纯视频笔记）：`https://xhslink.com/o/6EqXuKxKzON` → `302` 跳转包含 `type=video`，页面文案仅百余字，核心信息在视频画面与口播中，应入库为 `video_note` 并走下载/音频抽轨/ASR 转写/AI 视频笔记。

当前系统在以下 4 处形成结构性卡点：

| 断点                          | 现状实现位置                                                                                       | 产生的问题                                                                                                                                                                                                                   |
| ----------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. 入口静态硬分流失明**     | `packages/shared/src/video-routing.ts` (`classifyClipUrl`) 与 `CaptureModal.tsx`                   | 入队前仅靠 URL 正则硬劈为 `ClipQueueService` 和 `VideoJobQueue`。小红书（`xhslink.com` / `/explore/<id>`）、抖音图文/视频等混合平台全部落入 `article_clip`，样本 B 只存下 1 张静态封面，且无法把已抓取状态无损移交视频队列。 |
| **2. 采集器是一次性黑盒**     | `apps/desktop/src/main/clip/electron-capturer.ts`                                                  | `capture(url)` 在 `finally` 立即销毁隐藏 `BrowserWindow`。遇到“展开全文”、切 Tab、异步 JSON 视频流或试洗失败时窗口已死；且像小红书 `xsec_token` 二次重开页面即失效，AI 无法介入操控。                                        |
| **3. LLM 底座仅单轮纯文本**   | `apps/desktop/src/main/video/openai-llm.ts`                                                        | 仅拼装 `[system, user]` 字符串，缺乏多模态图片输入、多步 Tool Calling 循环、结构化校验与流式工具步骤推送。                                                                                                                   |
| **4. 知识库无目录与分块检索** | `packages/shared/src/document.ts`、`migrations.ts`、`apps/server/src/db/schema.ts`、`md-mirror.ts` | 仅支持扁平 `kind` + `tags`，缺少多级文件夹与云同步/Obsidian 镜像映射、缺少 AI 改正文前的原稿保护机制、缺少面向长文问答的段落分块检索。                                                                                       |

### 1.2 目标全局架构图

遵循「**90% 确定性快路径（0 Token）打底 + 按需多模态智能体调用原子引擎 + 本地知识库受控工具集**」原则：

```mermaid
flowchart TD
  U["统一入口: CaptureModal / 侧栏 / 右侧 AI 助手"] --> T0{"Tier 0: 0 Token 确定性快筛\nURL / 302 Location / __INITIAL_STATE__"}

  T0 -->|"明确视频站点或 note.type=video"| VQ["VideoJobQueue + LocalVideoRunner\nyt-dlp / 直链下载 + ffmpeg + ASR"]
  T0 -->|"常规网页且清洗验收通过"| AR["ClipService + clip-engine\nMarkdown + CAS Blobs"]
  T0 -->|"形态模糊或清洗残缺/折叠"| SESS["CapturePageSession\n驻留隐藏窗口 + 嗅探流 + JSON 环形缓冲"]

  SESS --> RT["Unified Agent Runtime\napps/desktop/src/main/agent/\nVercel AI SDK + 单一多模态主 LLM"]
  U -->|"自动归档 / 正文整理 / 全库问答"| RT

  RT --> CT["Capture Toolset\ninspect_scene / interact / preview_clean\nhandoff_to_video / commit_article"]
  RT --> OT["Organizer & Tidy Toolset\nlist_folders / assign_folder_tags\ntidy_single_doc / synthesize_note"]
  RT --> QT["Knowledge Q&A Toolset\nget_catalog / search_chunks\nread_section / get_active_doc"]

  CT -->|"无损移交 PreCapturedVideoHandoff"| VQ
  CT -->|"验收通过落盘"| AR
  CT -->|"沉淀声明式规则"| LSS[("SQLite v4\nlocal_learned_site_specs")]
  LSS -.->|"脱敏候选上报"| CLOUD["apps/server\n权威 SiteSpec + 候选池 + Sync"]

  OT --> DB[("SQLite v5/v6\ndocuments.folder_path\ndocument_revisions\ndocument_chunks_fts")]
  QT --> DB
  AR --> DB
  VQ --> DB
  DB --> MIRROR["MdMirrorService\n物理子目录 + Frontmatter"]
  DB --> CLOUD
```

### 1.3 工程硬约束与依赖兼容清单

编码启动前必须严守以下仓库边界（参见 `AGENTS.md`）：

| 约束维度                  | 具体红线与落地方案                                                                                                                                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **单模型极简配置**        | 仅保留 `llm`（升级为图文多模态主模型）与 `asr` 两个槽位；不强迫用户单独配视觉模型或 Embedding 模型。若用户自配纯文本 LLM 拒收图片块，运行时自动降级为纯 DOM 骨架模式。                                                  |
| **SDK 与依赖兼容性**      | 仓库当前使用 `TypeScript 6.0.3`、`Zod 4.6.7`、`Electron 45`、`Node 24`。引入 `ai` + `@ai-sdk/openai-compatible` 时必须选用支持 **Zod v4 / Standard Schema** 的版本（AI SDK v5/v6+），且仅作为 `apps/desktop` 依赖安装。 |
| **Monorepo 层级边界**     | `packages/core` 与 `packages/shared` 严禁引入 `ai` SDK、Electron、Node 或 DOM API；`apps/desktop/src/renderer` 严禁直接导入 `main`、`core`、`clip-engine`、`site-specs` 或 `node:*`。                                   |
| **代码体积与 React 规范** | ESLint 强制单文件 `<= 350` 非空/非注释行，所有新模块按职责细拆；渲染层 `components/**` 禁止直接调用 `useEffect`，所有 IPC 订阅与流式状态收敛到 `apps/desktop/src/renderer/src/hooks/`。                                 |
| **合规与反风控底线**      | Capture Agent **严禁**尝试点击、破解或绕过 CAPTCHA、Turnstile、登录墙或付费墙；检测到访问门禁时直接通过 `BrowserTabService` 拉起内置浏览器标签页交由用户本人操作。                                                      |
| **桌面端视觉与无障碍**    | 严格遵循 `visual-spec.md` 与 `ui-anti-patterns.md`：使用 Phosphor React 图标与 Radix 菜单、仅使用 `tokens.css` 语义色阶、禁止渐变/毛玻璃/发光阴影/悬浮缩放、`>= 4.5:1` 文字对比度。                                     |

---

## 二、Stage 1 详细实施拆解：多模态 Agent 底座、会话式抓取分流与规则自进化

### 2.1 目标与交付范围

- 打通统一多模态 Agent 运行时，升级主 LLM 支持图文输入与多步 Tool Calling。
- 把 `electron-capturer.ts` 拆解为可驻留会话的 `CapturePageSession`，实现**小红书等图文/视频混合链接 0 Token 快筛 + 疑难页多模态 AI 编排 + 无损跨队列移交**。
- 实现物理隔离的本地自进化规则表 `local_learned_site_specs`（带云端版本绑定热救场机制）与服务端脱敏候选规则收集。
- **数据层影响**：仅新增桌面端 SQLite `v4` 本地表 + 可选服务端候选表；**不改动 `packages/shared` 文档同步契约**。

### 2.2 模块与文件拆分设计（每个源文件严格控制在 <= 350 行）

#### A. 多模态 Agent 运行时（`apps/desktop/src/main/agent/`）

| 文件路径                                                              | 核心职责与关键接口                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/main/agent/types.ts`                                | 定义 `AgentRunContext`、`AgentStepTrace`、`AgentImageInput`（`Uint8Array` + `mimeType`）、`AgentModelCapabilities` 等内部契约。                                                                                                                               |
| `apps/desktop/src/main/agent/model-provider.ts`                       | 基于当前 `AiProviders` 中的单一主 `llm` 配置构建 `@ai-sdk/openai-compatible` 模型实例；复用 `bailian-defaults.ts` 密钥隔离与 `electron.net.fetch` / 代理透传；提供纯文本降级检测（遇到上游返回不支持 `image_url` 错误时自动去掉图片重试一次并记录降级原因）。 |
| `apps/desktop/src/main/agent/agent-runner.ts`                         | 封装 `generateText` / `streamText` 统一入口，强制注入 `stopWhen: stepCountIs(maxSteps)`、全局 `AbortSignal` 与单次超时护栏；把每步 Tool 名称、耗时与摘要写入 `ClipTraceStep`（对接 `ADR-0008` 飞行记录仪，不记录原文内容与密钥）。                            |
| `apps/desktop/src/main/video/ai-provider-test.ts`（扩展现有测试连接） | 保留现有轻量连通测试，按需支持一键校验主模型的「基础对话 + 最小图片块多模态」兼容性，给用户明确中文反馈。                                                                                                                                                     |

#### B. 会话式采集控制器与 3KB 编号 DOM 骨架

| 文件路径                                             | 核心职责与关键接口                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/capture-engine/src/dom-skeleton.ts`        | 洁净室零依赖页面脚本：跳过 `<script>`/`<style>`/`<svg>` 与不可见节点，折叠单子壳 `<div>`，按视觉块输出 `<= 3 KB` 的编号统计大纲：`[id] <tag.class> 面积:WxH 字数:N 图:N 视频:N [可点击?] 预览:"前40字..."`，同时给可点击交互候选节点写入临时属性 `data-clipopo-aid="<id>"` 供精准点击。                                                                                                                                                                                                                                                                                                             |
| `apps/desktop/src/main/clip/network-json-ring.ts`    | 轻量 CDP `Network` 旁路监听器（仅按需挂在隐藏采集窗，不监听用户交互浏览窗）：只缓存 `application/json` 响应体中命中媒体关键字（`mp4`/`m3u8`/`vimeo`/`playinfo`/`stream`）的紧凑摘录，单窗口内存硬上限 `<= 2 MB`、最多 `30` 条，会话 `dispose()` 时立即解绑清零。                                                                                                                                                                                                                                                                                                                                    |
| `apps/desktop/src/main/clip/capture-page-session.ts` | 将 `electron-capturer.ts` 拆为有状态会话对象：<br>• `openAndSettle(url)`：沿用现有 `spa-readiness.ts` + `traffic-aware-scroll.ts` 流量/DOM 静默与门禁检测，完成后**保持窗口存活**；<br>• `extractSceneDigest()`：抓取 `<= 1280px` 缩放 JPEG + 执行 `dom-skeleton.ts` + 汇总已嗅探音视频流与状态提取器结果；<br>• `clickAgentNode(aid)` / `scrollStep(deltaY)`：执行非风控交互后调用 `settleViewportZero` 等待 DOM 静默；<br>• `collectSnapshot()`：产出完整 `CapturedPage` 供内存 `dryRunClean`；<br>• `dispose()`：清理监听器、销毁窗口。`electron-capturer.ts` 保留对外 `PageCapturer` 兼容门面。 |

#### C. 双层分流器、Capture Agent 工具集与小红书视频无损转交通路

| 文件路径                                                                                                                | 核心职责与关键接口                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/main/clip/url-precheck.ts`                                                                            | **Tier 0A（入队前/打开前 0 Token 预判）**：对短链（如 `xhslink.com`、`b23.tv`、`v.douyin.com`）发起单跳 `fetch(url, { redirect: 'manual' })` 仅读取 `Location` 响应头，不访问落地页、不消耗 `xsec_token`；识别 `type=video` 与 `type=normal` 等显式形态标记。                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `apps/desktop/src/main/clip/capture-triage.ts`                                                                          | **Tier 0B + Tier 1 裁判调度器**：<br>1. 页面就绪后优先检查确定性信号（如 `xiaohongshu-extractor` 的 `note.type === 'video'`、`mediaHints` 构成、正文清洗字数与降级标记）；<br>2. 仅当形态存疑（例如同时存在视频播放器与中等长度正文、未知平台视频页）或确定性清洗出现空壳/疑似截断/缺失正文容器时，唤醒 Capture Agent（`maxSteps = 6`）。                                                                                                                                                                                                                                                                                                                                                                                       |
| `apps/desktop/src/main/agent/tools/capture-tools.ts`                                                                    | 向 Capture Agent 注册 6 个强类型 Zod 工具：<br>1. `inspect_scene`：返回最新截图 + 3KB DOM 骨架 + 已嗅探流列表；<br>2. `click_element({ aid })`：点击「展开全文 / 切 Tab / 关闭营销浮层」，内置门禁关键字拦截（拒绝点击登录/付费/验证按钮）；<br>3. `scroll_viewport({ direction })`：按需单步触发懒加载或虚拟滚动片段；<br>4. `search_network_json({ pattern })`：检索内存环形缓冲中的深层视频流 JSON；<br>5. `preview_clean({ contentSelector, removeSelectors })`：在内存中试跑 `clip-engine`，只返回 `{ title, wordCount, imageCount, videoCount, head120, tail120 }` 摘要供 AI 验收；<br>6. `finish_triage({ decision: 'article' \| 'video_note' \| 'need_human_browser', ... })`：结束循环并输出结构化裁决与可沉淀选择器。 |
| `apps/desktop/src/main/video/pre-captured-handoff.ts` & `apps/desktop/src/main/video/resolvers/xiaohongshu-resolver.ts` | **无损跨管线移交**：定义 `PreCapturedVideoHandoff`（包含 `sourceUrl`、`canonicalId`、`title`、`author`、`description`、`posterUrl`、`directStreamUrl`、`referer`、`cookies`）。当小红书等混合平台被判定为 `video_note` 时，直接把已获取的 `.mp4` 流地址与 `persist:webclip` Cookie 注入 `VideoJobQueue`，绕过易失效的 `yt-dlp` 二次网页抓取，走 `safe-media-fetch` 直下 + `ffmpeg` 提音频 + `DashScopeAsrAdapter` 转写 + 主模型生成结构化 `video_note`（同时把作者原配文保留在笔记头部或参考区）。                                                                                                                                                                                                                              |
| `apps/desktop/src/renderer/src/components/CaptureModal.tsx` & 队列协同                                                  | `CaptureModal` 不再因为静态正则不认识小红书而死锁分流；未知或混合域名统一进入智能采集调度，若裁决为 `video_note` 则平滑移交 `VideoJobQueue` 并在任务列表标注“已识别为视频笔记并转入视频解析”。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

#### D. 本地自进化规则表与云端权威版本绑定机制

| 文件路径                                                                          | 核心职责与关键接口                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/main/db/migrations.ts` (`v4`)                                   | 新增物理隔离表 `local_learned_site_specs(id, domain, url_pattern, spec_json, learned_against_cloud_version, last_verified_at, success_count, fail_count, created_at, updated_at)`；严禁混写进 `kv_state` 的 `cached_site_specs`。                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `apps/desktop/src/main/clip/learned-site-specs.ts`                                | 实现 **云端权威优先 + 版本绑定热救场** 状态机：<br>1. 查权威库（内置 + 云端热发 `cached_site_specs`），记下当前云端版本指纹 `cloudVersion`；<br>2. 若权威库无专属规则（仅落入 `generic`），直接匹配 `local_learned_site_specs`（0 Token）；<br>3. 若权威库有专属规则，默认走云端权威；**仅当**本地存在 `learned_against_cloud_version === cloudVersion` 的有效救场补丁时，临时优先跑该本地补丁；<br>4. 一旦云端同步拉回新版本（`cloudVersion` 变化），自动失效旧版本绑定的本地补丁，回归云端权威；<br>5. 校验强约束：通过 `validateSiteSpecOverride` 仅允许纯声明式 CSS 选择器与安全展开点击动作，绝不存任意 JS；设置页提供「查看/清除本地学习规则」入口。 |
| `apps/server/src/db/schema.ts` & `apps/server/src/routes/site-spec-candidates.ts` | （可选同阶段上线）服务端新增 `site_spec_candidates` 表与 `POST /v1/clip/site-spec-candidates`：仅在 `diagnosticsUploadEnabled && effectiveSyncPolicy === 'cloud_sync'` 时异步上报脱敏后的 `{ domain, urlPattern, specOverride, metrics }`（按 `(domain, specHash)` 聚合计数，无 Cookie、无 Token、无原文），供管理员审核转正并合入权威 `site-specs` 下发全网。                                                                                                                                                                                                                                                                                             |

### 2.3 Stage 1 核心时序图

```mermaid
sequenceDiagram
  participant User as "用户 (CaptureModal)"
  participant Triage as "CaptureTriage / Tier 0"
  participant Sess as "CapturePageSession"
  participant Agent as "Capture Agent (Vercel AI SDK)"
  participant Clean as "clip-engine / LocalStore"
  participant VideoQ as "VideoJobQueue (ASR + LLM)"

  User->>Triage: 提交 URL (如 xhslink.com/o/...)
  Triage->>Triage: Tier 0A 单跳 302 Location 预判
  Triage->>Sess: openAndSettle(url) 保持隐藏窗口存活
  Sess-->>Triage: 页面状态 (__INITIAL_STATE__) + 嗅探流 + 初步清洗指标

  alt Tier 0 明确为独立视频笔记 (如 xhs note.type=video)
    Triage->>VideoQ: 无损移交 PreCapturedVideoHandoff (直链 + Cookie + 封面 + 文案)
    Triage->>Sess: dispose()
    VideoQ-->>User: 下载/抽轨 → ASR 转写 → 生成 video_note
  else Tier 0 明确为正常图文且验收合格
    Triage->>Clean: 归档媒体 + 写入 article_clip
    Triage->>Sess: dispose()
  else 形态模糊或清洗残缺 (触发 Tier 1)
    Triage->>Agent: 启动多模态循环 (<= 6 步)
    Agent->>Sess: inspect_scene() → JPEG + 3KB 编号 DOM 骨架
    Agent->>Sess: click_element / scroll / search_network_json
    Agent->>Clean: preview_clean(selectors) 仅返回统计摘要
    Agent-->>Triage: finish_triage(decision + verifiedSpec)
    opt 学习到有效声明式规则
      Triage->>Clean: 写入 local_learned_site_specs (绑定 cloudVersion) + 可选脱敏上报
    end
    Triage->>Sess: dispose()
  end
```

### 2.4 Stage 1 验收清单

- [ ] 样本 A（`https://xhslink.com/o/2HEb9GsEErJ`）以 0 Token 走 `article_clip` 完整保存 Live Photo 附件；
- [ ] 样本 B（`https://xhslink.com/o/6EqXuKxKzON`）及 `/explore/<id>` 视频笔记自动识别并无损移交 `VideoJobQueue`，成功生成带音频转写与结构化摘要的 `video_note`（不再只存 1 张封面）；
- [ ] 构造“折叠正文按钮 / 伪空壳 / 深层 JSON 视频流”模拟页面单测，Capture Agent 能在 `<= 6` 步内完成展开/试洗/移交，并把已验收选择器写入 `local_learned_site_specs`；
- [ ] 验证版本让位单测：模拟云端 `SiteSpec` 版本号升级后，绑定旧版本的本地救场规则自动失效并切回云端权威规则；
- [ ] 验证安全红线单测：页面含登录墙/验证码时 Agent 绝不点击门禁元素，正确转交内置浏览器。

---

## 三、Stage 2 详细实施拆解：路径式多级文件夹、自动归档与原稿保护整理

### 3.1 目标与交付范围

- 为文档体系引入**路径式多级文件夹（`folderPath`，最多 3 层）**，贯穿 `@clipopo/shared`、本地 SQLite、云端 PostgreSQL 同步和本地 Obsidian MD 镜像目录。
- 落地 Organizer & Tidy Agent：支持新剪藏轻自动归入已有文件夹/标签、历史未归档批量整理预览确认、单篇正文整理前的**原稿快照冻结与一键还原**，以及多篇文档综合整理输出新笔记。

### 3.2 数据契约、数据库迁移与 MD 镜像映射

#### A. 共享契约（`packages/shared/src/document.ts`）

新增纯函数与 Zod Schema（遵循 `AGENTS.md`：实现前已由 `ADR-0010` 锁定）：

- `normalizeFolderPath(raw: string | null | undefined): string | null`：
  - 统一使用 `/` 分隔、去除首尾 `/`、折叠连续空白；
  - 最大层级 `<= 3`（如 `AI与开发/Agent架构/案例`），每段 `1..48` 字符；
  - 严格拒绝 `.`、`..`、控制字符、文件系统非法字符（`\ : * ? " < > |`）以及 Windows 保留设备名（`CON`/`PRN`/`AUX`/`NUL`/`COM1..9`/`LPT1..9`），确保跨 macOS/Windows MD 镜像 100% 安全；
  - `null` 或空字符串代表「未归档」。
- `CloudDocumentSchema` 与 `SyncPushDocSchema` 新增可选字段 `folderPath: FolderPathSchema.nullable().optional()`：
  - 服务端对未传 `folderPath` 的旧版本客户端保留原值或默认 `null`，实现平滑滚动升级。

#### B. 本地 SQLite（`v5`）与云端 PostgreSQL 迁移

- **Desktop SQLite `v5`（`apps/desktop/src/main/db/migrations.ts`）**：
  1. `documents` 表新增 `folder_path TEXT` 及索引 `idx_documents_owner_folder(owner_user_id, folder_path, updated_at DESC)`；
  2. 新增 `folders_meta(owner_user_id, path, created_at, updated_at)`：支持用户创建尚无文档的空文件夹，以及重命名/删除文件夹时事务批量更新 `documents.folder_path` 前缀并标记受影响文档为 `pending_upload`；
  3. 新增 `document_revisions(id, doc_id, owner_user_id, kind, title, content_md, created_at)`：专门用于保存 `kind = 'original_capture'`（单篇采集文档首次被 AI 正文整理前冻结的原稿快照，每篇保留 1 份不可变原稿 + 最近最多 3 份整理前快照，防止无限膨胀）。
- **Server PostgreSQL（`apps/server/src/db/schema.ts`）**：
  - `documents` 表新增可空列 `folder_path text`，在 `/v1/sync/push` 与 `/v1/sync/pull` 中随常规文档字段透传，无需独立文件夹同步协议。

#### C. Obsidian / 本地 MD 镜像联动（`apps/desktop/src/main/mirror/md-mirror.ts`）

- 镜像路径从 `<absRoot>/<slug>-<shortId>/index.md` 升级为：
  - 未归档：`folderPath === null` → `<absRoot>/<slug>-<shortId>/index.md`（与现有结构完全兼容）；
  - 已归档：`folderPath = "AI与开发/Agent架构"` → `<absRoot>/AI与开发/Agent架构/<slug>-<shortId>/index.md`；
- 在 YAML Frontmatter 中增加 `folder: "AI与开发/Agent架构"`；
- 在 `kv_state` 维护每篇文档上一次镜像落盘的相对路径：当文档移动文件夹或文件夹改名时，先写入新目录再清理旧目录及变空的中间父目录，确保幂等不留孤儿文件。

### 3.3 Organizer & Tidy Agent 工具集与分级确认流

| 模块文件                                               | 核心能力与安全边界                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/main/agent/tools/organizer-tools.ts` | 注册 5 个确定性工具：<br>1. `list_folder_tree()`：返回现有文件夹树与各目录文档数量、常用标签；<br>2. `read_doc_metadata_batch(docIds)`：读取标题、来源域名、摘要前 600 字、现有标签；<br>3. `assign_existing_folder_and_tags({ docId, folderPath, tags })`：仅允许写入**已存在**文件夹；<br>4. `propose_organization_plan({ createsFolders, moves, tagUpdates })`：输出结构化变更提案供前端弹窗确认（适用于新建文件夹或批量整理历史未归档文档）；<br>5. `propose_content_tidy({ docId, mode, instruction })` / `create_synthesis_note({ sourceDocIds, title, folderPath, contentMd })`。 |
| `apps/desktop/src/main/agent/auto-organizer.ts`        | 订阅新剪藏入库事件（设置页提供开关，默认可按需开启）：仅对匹配度高且命中**已有文件夹**的新剪藏静默归类与补标签；不擅自建杂乱新目录。                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `apps/desktop/src/main/db/document-revisions.ts`       | AI 应用单篇正文整理前，事务内检查是否已有 `original_capture` 快照，没有则先冻结一份当前原稿，再写入整理后 `contentMd`；提供 `getOriginalCapture(docId)` 与 `restoreOriginalCapture(docId)` IPC 供阅读器顶部提示条一键对照/还原。                                                                                                                                                                                                                                                                                                                                                         |

### 3.4 左侧边栏文件夹树 UI 改造

- 遵循 `visual-spec.md` 与 `ui-anti-patterns.md`：
  - 在 `Sidebar` 现有 4 类文档筛选下增加可折叠的「文件夹」分组（含「未归档」计数与最多 3 级缩进，不堆砌彩色装饰图标，统一使用 Phosphor 16px/14px 线性文件夹图标）；
  - 文件夹右键与更多菜单复用 Radix `ContextMenu` / `DropdownMenu`（新建子文件夹、重命名、AI 整理此文件夹、删除并把文档退回未归档）；
  - 批量归档提案使用复用 `Dialog` 原语的勾选预览列表，支持用户取消某条移动或改名新文件夹后再点击「应用整理」。

### 3.5 Stage 2 验收清单

- [ ] `normalizeFolderPath` 单测覆盖路径遍历、Windows 非法字符、超 3 层截断/拒绝、首尾斜杠清理；
- [ ] 双设备云同步集成测试（`apps/server` + `CoreSyncEngine`）：设备 A 移动文档至 `AI/Agent` 后，设备 B `pull` 后路径一致，旧客户端缺省字段不报错；
- [ ] `MdMirrorService` 单测：移动文档文件夹与重命名父文件夹后，物理子目录正确迁移且旧目录与空目录被彻底清理；
- [ ] 正文整理原稿保护单测：AI 整理文档后 `document_revisions` 冻结 `original_capture`，一键还原后内容逐字恢复且触发同步；
- [ ] 浅/深色双主题、键盘导航、紧凑窗口及对比度测试（`renderer-styles.test.ts`）全部通过。

---

## 四、Stage 3 详细实施拆解：Agentic 多路分块检索与右侧栏并排全库问答

### 4.1 目标与交付范围

- 不引入任何外部 Embedding 模型或本地百兆级向量模型，基于现有 `node:sqlite` 的 `fts5(trigram)` 升级为**标题感知段落分块全文索引 + 目录/标签元数据导航**。
- 在现有可调宽右侧栏（`RightOutlinePanel`）平滑演进出「`文档信息` / `AI 助手`」并排抽屉，实现当前文档追问、一键触发整理以及全库多步检索个性化问答（回答带可点击 `doc://` 引用跳转且不断开对话）。

### 4.2 SQLite 分块全文索引设计（`v6`）

| 模块文件                                          | 核心设计                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/main/db/migrations.ts` (`v6`)   | 新增两张本地表：<br>1. `document_chunks(id, doc_id, owner_user_id, chunk_index, heading_path, content, char_count, updated_at)`；<br>2. `document_chunks_fts USING fts5(doc_title, folder_path, heading_path, tags_text, content, content='document_chunks', content_rowid='rowid', tokenize='trigram')` + 自动增删改触发器。                            |
| `apps/desktop/src/main/agent/markdown-chunker.ts` | 纯 TS 标题感知切片器：<br>• 按 Markdown `H1 / H2 / H3` 与代码块边界切分（绝不把围栏代码块从中腰斩），每块目标 `400–800` 字、相邻块保留 `~80` 字重叠上下文；<br>• 视频笔记按时间轴章节与摘要块切分，保留 `[MM:SS](#t=...)` 锚点；<br>• 索引更新：文档创建/编辑/改文件夹/删除时增量重切该篇；首次升级到 `v6` 时后台每批 20 篇分时重建存量索引，不卡顿 UI。 |

### 4.3 Knowledge Q&A Agent 检索与深读工具集

文件：`apps/desktop/src/main/agent/tools/knowledge-qa-tools.ts`（预留 `LibrarySearchPort` 接口以便未来按需扩展向量混合检索）：

1. **`get_library_catalog()`**：返回文件夹树统计、高频标签 Top 30、最近更新 20 篇文档标题，让模型先掌握用户知识库全貌与个人关注领域；
2. **`search_chunks({ queries, folderPath?, tags?, kind?, dateAfter?, limit? })`**：
   - 支持模型一次传入 `1–4` 组同义/中英扩展关键词（解决单关键词 FTS5 漏召回问题）；
   - 对短于 3 字的中文词自动回退 `LIKE` 匹配（沿用现有 `local-store-search.ts` 技巧），返回按命中频次与时间综合排序的 Top-K 紧凑片段（每条仅返回 `{ docId, title, folderPath, headingPath, chunkIndex, snippet }`，严控上下文 Token）；
3. **`read_document_section({ docId, chunkIndex, radius })`**：按需深读目标片段前后相邻块，避免把整篇几万字原文盲目塞进上下文；
4. **`get_active_reading_context()`**：获取中间主画布当前正在阅读的文档 ID、标题、大纲与用户选中文本；
5. **强引用规范**：System Prompt 约束回答涉及用户资料库事实时必须附带标准内部链接 `[文档标题 · 章节](doc://<docId>?chunk=<n>)`，严禁编造不存在的文档 ID。

### 4.4 右侧栏并排 AI 助手抽屉与流式 IPC

| 模块文件                                                                             | 核心设计（严格遵循 `visual-spec.md` 与 `ui-anti-patterns.md`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/desktop/src/shared/agent-ipc-schemas.ts`                                       | 新增流式会话契约：`AGENT_CHAT_SEND`、`AGENT_CHAT_ABORT`、`AGENT_CHAT_EVENT`（事件类型：`tool_start` / `tool_done` / `text_delta` / `proposal` / `done` / `error`），以及本地会话历史持久化（SQLite `agent_threads` / `agent_messages`）。                                                                                                                                                                                                                                                                                                                                                  |
| `apps/desktop/src/main/agent/chat-service.ts`                                        | 编排 `streamText` 流式对话，根据前端选择的范围（`当前文档` / `当前文件夹` / `全库`）动态装配 `KnowledgeQaTools` 与 `OrganizerTools`（用户在聊天里直接说“把这篇文档整理一下”或“把未归档的 AI 文章归类到文件夹”也能无缝触发 Stage 2 工具与预览确认卡片）。                                                                                                                                                                                                                                                                                                                                   |
| `apps/desktop/src/renderer/src/hooks/useAgentChat.ts`                                | 收敛所有 `AGENT_CHAT_EVENT` IPC 监听、流式文本增量拼接、中止取消与历史线程切换（不把 `useEffect` 写进视图组件）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `apps/desktop/src/renderer/src/components/RightOutlinePanel.tsx` & `AgentDrawer.tsx` | 复用现有可调宽右侧栏槽位，顶部使用 `SegmentedControl` 在 `信息` 与 `AI 助手` 间切换：<br>• 顶部轻量范围胶囊：`当前文档` / `当前文件夹` / `全库`；<br>• 对话气泡采用克制的桌面灰阶层级（`--canvas` / `--surface` + `1px solid var(--line)`），工具调用过程以单行中性状态条呈现（如 `已检索 4 篇相关文档 · 正在深读《...》`），无发光/渐变/跳动；<br>• 点击回答中任意 `doc://` 引用链接时，通过现有 `handleSelectDoc`（含 `guardEditExit` 未保存草稿保护）在中间阅读区打开目标文档并定位到对应章节，右侧对话上下文保持不断开；<br>• 输入框严格检查 `isComposing` 防止中文输入法 Enter 误发。 |

### 4.5 Stage 3 验收清单

- [ ] `markdown-chunker` 单测：验证中英文混合、代码块不截断、多级标题面包屑、视频时间戳保留；
- [ ] `document_chunks_fts` 检索单测：覆盖 2 字中文回退、多组扩展词并集召回、按 `folderPath`/`tags`/`kind` 过滤、文档编辑/删除后分块索引同步更新；
- [ ] 流式问答与取消中止测试：验证 `tool_start → text_delta → done` 与中途 `AbortSignal` 干净收尾；
- [ ] 点击 `doc://` 引用无损跳转测试（编辑态触发保存保护、阅读态切换中间画布且右侧栏对话不丢）；
- [ ] 浅/深色双主题、键盘焦点恢复、紧凑窗口与缩放、对比度测试全部通过。

---

## 五、新多模态模型到位后的开工检查单与提交规范

等你提供新的图文多模态大模型配置（BaseURL、Model Name、API Key）后，按以下最小风险顺序推进，严格遵守 `AGENTS.md` 将 `chore:`/`refactor:` 与 `feat:` 分开提交：

1. **前置冒烟（10 分钟）**：
   - 更新 `apps/desktop/src/main/video/bailian-defaults.ts`（或通过设置写入新多模态模型）并验证三项能力：① 基础文本对话；② 发送缩略 JPEG 图片多模态识图；③ 标准 OpenAI-compatible `tools` 多步函数调用。
   - 安装 `ai` 与 `@ai-sdk/openai-compatible` 至 `apps/desktop`，先跑一轮 `pnpm check` 确认与 `zod@^4.6.7` + `typescript@^6.0.3` 零类型冲突。
2. **Stage 1 提交切片**：
   - Commit 1 (`chore(desktop)`): 接入 `Vercel AI SDK` 运行时底座与多模态模型工厂；
   - Commit 2 (`refactor(desktop)`): 将 `electron-capturer.ts` 拆出 `CapturePageSession` 会话控制器（保持现有单测全绿）；
   - Commit 3 (`feat(capture-engine,desktop)`): 新增 3KB 编号 DOM 骨架、`Tier 0` 快筛、多模态 Capture Agent 编排与小红书 `PreCapturedVideoHandoff` 视频转写通路；
   - Commit 4 (`feat(desktop,server)`): 落地 `local_learned_site_specs` 云端版本绑定热救场机制与脱敏候选规则上报。
3. **Stage 2 提交切片**：
   - Commit 5 (`feat(shared,server,desktop)`): 新增 `folderPath` 跨端契约、SQLite `v5` / PostgreSQL 迁移与 `MdMirrorService` 物理目录联动；
   - Commit 6 (`feat(desktop)`): 落地 `document_revisions` 原稿快照保护、Organizer & Tidy Agent 工具集与左侧栏文件夹树 UI。
4. **Stage 3 提交切片**：
   - Commit 7 (`feat(desktop)`): 落地 SQLite `v6` 标题感知分块 FTS5 索引与 Knowledge Q&A Agent 工具集；
   - Commit 8 (`feat(desktop)`): 落地右侧栏并排 `AI 助手` 抽屉、流式问答体验与 `doc://` 引用无损跳转。

每个 Commit 合并前均以 `pnpm check`（及涉及桌面端时的 `pnpm --filter @clipopo/desktop build`）全绿为硬门禁，并同步更新 `docs/changelog.md` 与 `docs/ui-roadmap.md`。
