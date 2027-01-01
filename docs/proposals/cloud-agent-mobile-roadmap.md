# 架构总纲与四阶段实施路线图：云控双端、双 Runner、共享 Agent Core 与手机端

- **日期**: 2026-12-29
- **状态**: 已拍板确认（基于 95 题产品决策记录与 `/grill-me` 架构访谈）
- **关联文档**:
  - [代码结构重构与迁移实施方案](./code-structure-migration.md)（文件分工、切换顺序和分步验收）
  - [ADR-0011: Server-Authoritative Control Plane, Dual-Runner Execution, Shared Agent Core, and Mobile App](../adr/0011-cloud-control-plane-dual-runner-agent-and-mobile.md)（取代 [ADR-0010](../adr/0010-multimodal-agent-runtime-and-knowledge-workspace.md)） · [ADR-0012](../adr/0012-server-cleaning-and-workspace-boundaries.md) · [ADR-0013](../adr/0013-multi-device-scheduling-and-cloud-authoritative-writes.md)
  - [ADR-0003](../adr/0003-capture-clean-engine-and-media-manifest.md) · [ADR-0005](../adr/0005-unified-site-spec-and-media-model.md) · [ADR-0007](../adr/0007-video-clipping-and-local-runner.md) · [ADR-0008](../adr/0008-clip-flight-recorder-and-failure-collection.md)
  - [Clipopo 桌面端全局视觉规范](../visual-spec.md) · [桌面端视觉与交互设计禁忌](../ui-anti-patterns.md) · [云服务器部署指南](../deploy-vps.md)

---

## 一、产品北极星与全局架构总览

### 1.1 首发闭环与核心指标

- **首发最小可交付闭环**：`手机系统分享 → 服务端统一任务队列调度（在线电脑优先，云端 Chromium 兜底）→ 手机 + 电脑两端阅读`。未安装桌面端的新用户可独立完成公开链接剪藏。
- **核心衡量指标**：有效剪藏率（内容不丢、无越权、无重复扣费）。
- **首批 8 类必测真实站点**：
  1. 抖音（图文、视频、Live）
  2. 小红书（图文、视频、Live）
  3. B站（图文、视频、Live）
  4. YouTube（视频）
  5. 微信公众号
  6. 知乎
  7. V2EX
  8. Linux.do
- **四大根本取舍（主动做减法）**：
  - 放弃「仅本地隐私模式」与未登录使用，所有入口需登录，任务与文档由服务端权威管理（电脑仅留本地读缓存与 Markdown 镜像导出）。
  - 放弃 BYOK（自带 Key），移除桌面源码硬编码百炼密钥，统一走平台托管 **Flash / Pro** 多模态模型与积分制。
  - 首期不做云端第三方登录态（Cookie）托管、不做手机端 5 分钟远程云浏览器过滑块、不做 AI 改写正文，均留到 Phase 4 演进。
  - 多端写入以服务端为唯一权威：元数据（目录/标签）与按 `mediaId` 媒体回填按 `syncSeq` 局部提交，正文编辑经 `baseVersion` 防旧稿静默覆写并保留最近 1 份回退快照（删除后只能显式恢复）；知识库组织采用 **最多 3 层路径式文件夹 `folderPath` + 标签**；删除进 **30 天回收站** 后自动回收无引用 Blob。

### 1.2 Monorepo 新包布局与边界

在现有 7 个 Workspace 包基础上，新增 1 个共享编排包（`packages/agent-core`）和 2 个应用宿主（`apps/cloud-runner`、`apps/mobile`），保持 `@clipopo/shared` 与 `@clipopo/core` 零平台/SDK 依赖：

```text
packages/
  shared/          # 跨端纯契约（新增 clip_jobs / folderPath / LWW / credits / agent-proposal 协议）
  site-specs/      # 声明式站点规则与公共审核合并
  capture-engine/  # 浏览器快照、DOM 静默、冻结媒体属性与采集提示、编号 DOM 摘要（零 Node/Electron）
  clip-engine/     # Server 调用，媒体预扫描与锚点保护 → defuddle 清洗 → 媒体前后对账 → Markdown 渲染
  core/            # 纯 TS 领域逻辑与端口定义（零 Node/DOM/AI SDK）
  agent-core/      # 【新增】共享 TS 智能体编排层（内部封装 Vercel AI SDK 适配器 + 正交工具契约）

apps/
  server/          # 统一控制面（API + PostgreSQL 队列/租约/检查点 + 平台 Flash/Pro & ASR 网关 + 积分 + FTS 问答）
  cloud-runner/    # 【新增】独立云端抓取进程（Playwright Chromium + 静态住宅 IP / 直连代理 + 音视频抽取）
  desktop/         # 瘦身重构：登录即用云控客户端 + 本地缓存/MD 镜像 + DesktopRunner + 内置浏览器人工验证
  mobile/          # 【新增】React Native + Expo Dev Build（Android 手机 + iPad 系统分享 + WebView 阅读）
```

### 1.3 全局组件与数据流拓扑

[ADR-0012](../adr/0012-server-cleaning-and-workspace-boundaries.md) 已明确清洗位置。两个 Runner 共享抓取脚本，所有新任务都由 `apps/server` 调用 `@clipopo/clip-engine` 清洗网页。首次、重抓和 AI 预览遵循同一分工。

```mermaid
flowchart TD
  MOB["apps/mobile (Expo RN)\nAndroid 手机 + iPad\n系统分享 / WebView 阅读 / 推送"] --> API
  DESK["apps/desktop (Electron)\n阅读编辑 / MD 镜像 / 内置浏览器\nDesktopRunner (心跳+接单)"] --> API

  API["apps/server (Hono + PostgreSQL)\n统一任务队列 / 租约 / 检查点 / 同步\nAI & ASR 平台网关 (Flash/Pro) / 积分结算\n服务端 FTS 问答与批量整理 Proposal"]

  API -->|"1. 电脑在线优先派租约"| DESK
  API -->|"2. 离线/超时/指定转云"| CR["apps/cloud-runner (独立进程)\nPlaywright Chromium 隔离上下文\n直连 / 静态住宅 IP 出口"]

  DESK --> ENG["packages/capture-engine"]
  CR --> ENG
  API -->|"清洗快照"| CLEAN["packages/clip-engine"]
  API -->|"问答与整理"| AGENT["packages/agent-core (Vercel AI SDK 适配)"]
  DESK -->|"按需解析"| AGENT
  CR -->|"按需解析"| AGENT

  DESK -->|"回传快照/轻音频/关键帧检查点"| API
  CR -->|"回传快照/轻音频/关键帧检查点"| API

  API --> COS["私有 COS (短时签名下载)\n/ 本地 Blob 存储适配"]
  API --> LLM["平台多模态模型 (Flash / Pro)\n& 语音转写 ASR"]
```

---

## 二、五大核心子系统设计精要

### 2.1 服务端统一控制面与双 Runner 调度（`apps/server` + `apps/cloud-runner` + `DesktopRunner`）

1. **核心表结构（PostgreSQL，与 [ADR-0013](../adr/0013-multi-device-scheduling-and-cloud-authoritative-writes.md) 及 Phase 1.3 迁移对齐）**：
   - `devices`（复用并扩展现有设备表，不另建独立 `runner_devices` 表）：`id`, `user_id`, `name`（用户可改别名）, `platform`, `runner_enabled`（桌面默认 `true`，手机 `false`）, `runner_order`（`#1` 主力 → `#2` 备用）, `last_seen_at`, `created_at`；移除设备立即吊销鉴权并释放其活跃租约。
   - `clip_jobs`：`id`, `user_id`, `url`, `canonical_url`, `custom_instruction`, `target_runner ('auto'|'desktop'|'cloud')`, `target_device_id`（可选锁死单机）, `overwrite_doc_id`（可选确认重抓目标）, `failed_device_ids`（记录本单已失败/超时设备以跳过防死循环）, `pool ('article'|'video')`, `status ('queued'|'leased'|'capturing'|'processing_ai'|'waiting_human'|'completed'|'failed'|'canceled')`, `lease_id`, `lease_owner_id`, `lease_expires_at`, `doc_id`, `gate_reason`, `failed_stage`, `error_code`, `error_message`, `created_at`, `updated_at`。
   - `clip_job_checkpoints`：`(job_id, step_key)` 联合主键，保存已验证的昂贵步骤产物引用（`step_name`、`media_id`、`payload` JSONB、关联存储键与 Blob 哈希）。`step_key` 使用共享契约的 `checkpointStepKey`，整页快照用 `html_snapshot`，同一页的视频转写按 `transcript:m2`、`transcript:m5` 分开。换租约不改变步骤标识。
   - `site_egress_policies`：按站点域名模式与任务池配置 `direct` 或 `residential_proxy`，统计成功率、人机验证率、耗时与流量成本（`C8`），Runner 无须感知代理供应商。
2. **派单、多主机顺位与跨机接力机制（`Q2 / B9 / B11 / L4`）**：
   - **双池账号级公平排队**：图文池与视频池独立并发配额，按 `user_id` 公平调度（配额不因单用户多台设备而翻倍），防止单用户连发 50 条长视频阻塞全站图文解析；每台个人电脑自行限制本机抓取并发。
   - **多电脑顺位与单机锁定**：在线桌面按 `runner_order`（`#1` 主力 → `#2` 备用）依次接单；离线机 `0ms` 跳过，多台在线时给更高顺位留 `15s` 短认领保护窗防抢单；未锁死单机时遇失败/超时/登录墙先顺延下一台，仅当整条顺位链均受限（或锁死单机受限）才静默转入 `waiting_human`（绝不跨机自动弹窗）；单机本机发起或显式锁主力时通过 `target_device_id` 严格绑定。
   - **提交去重与重抓确认**：同一用户短时间重复提交同一规范化 URL 自动合并；已收藏过的 URL 再次提交时返回 `DUPLICATE_BOOKMARK` 供前端弹窗询问是否携带 `overwrite_doc_id` 重新抓取（覆盖前自动保留 1 份历史正文快照，且保留原目录与标签）。
   - **分层接力（关键解耦）**：Runner 仅负责「网页抓取、视频下载、ffmpeg 抽轻音频与关键帧」并写入 `clip_job_checkpoints`；**网页清洗由 `apps/server` 从已验证的快照执行**。部分媒体缺失或接力拉取受保护资源失败时先落盘存活正文并明确标记降级，提醒用户在主力电脑或云端重解析。所有 Flash/Pro 大模型推理、视觉理解与 ASR 语音转写统一在 `apps/server` 网关执行。电脑抓完或抽完音频后哪怕立即合盖休眠，服务端也能无缝完成转写与总结并推送给手机（桌面端同时提供可选「执行任务期间防休眠」开关）。
   - **临时产物清理**：Runner 本地临时 HTML/原视频/音频在任务完成后立即删除，失败保留短 TTL 供排查后自动清理（`L6`）。

### 2.2 确定性媒体锚点保护与前后对账（解决 `openai.com/meet-skydive` 等富媒体长文）

彻底修复当前 `packages/clip-engine/src/clip.ts` 中「先 `defuddle` 清洗、再扫媒体」导致播放器容器被误删的结构缺陷（`D4 / D6 / D7 / D10 / D11`）：

1. **阶段 A（清洗前扫描与打锚点）**　Runner 用 `capture-engine` 冻结媒体属性。服务端在站点适配器还原内容后、Defuddle 运行前扫描 `<video>`、白名单播放器（YouTube、Vimeo、Bilibili、Wistia、Loom）、已知播放器容器和 Live Photo。记录每个位置的来源、封面、尺寸、时长和图注，使用播放属性判断装饰性动画。原位锚点示例为 `<figure data-clipopo-slot="s1"><img src="media://s1" alt="" /></figure>`。
2. **阶段 B（正文清洗）**　Defuddle 可能移除自定义属性，清洗器还可以通过本次生成的临时图片地址识别锚点。媒体标题在清洗后写回，避免被转换成重复图注。
3. **阶段 C（清洗后对账与缺失明示）**　正文媒体按出现顺序统一获得最终编号 `m1`、`m2` 等。对照临时槽位，逐项核对每次出现的位置。
   - 装饰性动画不计入内容媒体总数。旧版桌面仍按原规则直接保存装饰动画，不进入视频回填队列。
   - 六个内容视频只剩四个时，`diagnostics.mediaReconciliation` 返回缺失的两项，桌面诊断列出位置。正文和已保留的媒体仍可保存。
   - 无法直接解析播放地址时保留原位卡片、已有封面、原链接与重试入口。
   - **渐进展示**：主文档正文与图片立即落盘可读，内嵌视频保留原位卡片，媒体可异步回填。保存文章和归档视频默认不转写，按用户给 AI 的指令选择需要分析的视频。小红书 Live Photo 保持图文原始顺序并支持原位播放。

### 2.3 平台 AI/ASR 网关与积分结算体系（`K1–K4 / K7–K13`）

- **零客户端密钥**：彻底删除桌面端 BYOK 界面及 `bailian-defaults.ts` 内置密钥；服务端管理上游供应商凭证，向外仅暴露用户可选的 `modelTier: 'flash' | 'pro'`（两档均至少具备文本 + 图像多模态能力）。
- **两段式积分账本**：
  - `credit_accounts`（内测免费发放体验包，后续支持 Pro 统一积分）+ `credit_ledger`（按任务 ID 和同一检查点步骤标识去重，例如 `job-1:transcript:m2`）。
  - 执行前预留（`reserve`）→ 每步成功后按实际用量结算（`settle`）→ 失败/中止退回未消耗预留（`release`），杜绝重试重复扣费。
  - 前端任务详情与 AI 面板实时展示已消耗/预估积分并提供随时中止按钮；额度用尽或过期后旧内容仍可完整阅读与导出，仅暂停新增云处理。

### 2.4 共享 `packages/agent-core` 正交工具原语与 Proposal 写入安全

1. **为什么不会框死 AI**：在 `packages/agent-core`（封装 `Vercel AI SDK` 适配器）中为 Capture Agent 提供**分层正交原语**而非死板单一入口：
   - **只读自由侦察探针**：`get_dom_outline()`（编号 DOM 摘要）、`inspect_element(aid)`（查看任意陌生播放器 `<div>` 局部 HTML/属性/图注）、`capture_region_screenshot(aid)`（按需局部截图）、`query_network_candidates()`（查拦截到的 `.m3u8`/`.mpd`/`.mp4` 及媒体 JSON 响应）；
   - **确定性验真与动作工具**：`probe_media_url(url, referer)`（调 `yt-dlp --dump-json` / `ffprobe` 验明链接能否下载与音轨信息）、`register_media_slot(aid, resolvedUrl, note)`、`interact_element(aid)`（正文范围内有限展开折叠/切 Tab，拦截登录/购买/验证元素）、`preview_clean()`、`finalize_clip()`。
   - **严格防注入与预算熔断**：网页文本仅作为不可信数据传入；Capture 工具集**零知识库写入、零导出、零交易权限**（`F4`）；固定 6 步上限 + 时间上限 + 积分上限（`F9`）；**仅在用户手动触发或附带自然语言指令时唤起**（`F1 / A6`）。
2. **对话与写库分离（Proposal → Command → Commit）**：
   - **首期禁用 AI 改写正文（`G7 / G10`）**：总结结果留在对话气泡中，用户点「保存为笔记」另存为新文档（`Q1 / G1`）。
   - **低风险自动归档**：新剪藏仅自动匹配**已有** `folderPath` 与标签，服务端数据库提交成功后才回复确认（`G2 / H4`）。
   - **批量整理提案（`ActionProposal`）**：整理历史文档或新建文件夹时，服务端生成持久化提案卡片（按目标目录分组、可剔除单篇、查看前后差异），用户点击确认后服务端按 `batchId` 逐篇提交，第 61 篇失败保留前 60 篇，支持单篇重试或整批一键撤销（`G3 / G5`）。
3. **服务端统一知识库问答（`H5–H10`）**：
   - 服务端维护按 Markdown 标题分段（`H1–H3` + 代码块保护）的全文检索表；默认问答范围为当前打开文档，可扩展至当前目录或全库（手机端明确提示仅查云端可见内容）；证据不足时明确声明并列出已查范围；对话按会话保存并支持用户选择同步。

### 2.5 手机端 `apps/mobile`（React Native + Expo Dev Build）

- **技术栈**：Expo Development Build（CNG / Config Plugins），一次工程同时覆盖 Android 手机与 iPad，复用 `@clipopo/shared` 契约与链接解析函数；要求联网使用（`J7`）。
- **系统分享极速闭环**：接入 Android `ACTION_SEND` Intent 与 iOS Share Extension；收到分享文案后先在本地持久化轻量待发记录并**立即返回原 App**（不卡顿白屏，`J5`），后台自动确认服务端入队；若一条文案含多个链接（`J6`），提供快速勾选弹窗允许排除无关链接。
- **WebView 只读阅读器（`J9`）**：只做阅读、搜索、移动文件夹、打标签、删除（不做富文本编辑，`J8`）。通过 `react-native-webview` 加载精简只读 HTML/CSS 模板，原生级支持深浅色、表格、代码高亮、数学公式、小红书 Live Photo 播放、内嵌视频卡片与时间轴跳转；任务完成及需人工关注时发送系统推送通知（`J10`）。

---

## 三、四阶段垂直切片实施路线图

遵循 `L15`（先做一条从提交到同步的可运行链路）与 `A2`（优先跑通 `手机分享 → 云解析 → 两端阅读`）：

### Phase 1：首发最小闭环（手机分享 → 云解析 → 两端阅读 + 桌面瘦身）

> **目标**：哪怕不装电脑端，手机分享 8 大必测公开站链接也能经云端稳定抓取（含富媒体视频锚点保护），在手机和瘦身后的桌面端同步阅读。

**进度**　Phase 1.1 [共享契约与流程图](./code-structure-migration.md#2-phase-11-共享契约)与工程依赖边界已完成；Phase 1.2 媒体锚点保护、对账与转写解耦已完成；Phase 1.3 服务端多主机顺位队列、服务端唯一清洗入库与云端权威写入已完成；Phase 1.4 独立 `apps/cloud-runner` Playwright 抓取进程与 Docker Compose 同机隔离部署已完成。Phase 1.5 已完成[桌面切换](./code-structure-migration.md#15-桌面切换到服务端写入已实施)，新网页交给 CloudRunner，独立视频暂用现有字幕和预览帧。Phase 1.6.2 已接入移动端登录、应用内剪藏、任务列表与只读资料库。1.6.3 已接入原生分享和后台提交。1.6.4 已接入按设备开启的 Expo 通知，1.6.5 [Android 真机首轮及复测](../reviews/2026-12-30-public-capture.md)尚未达标，需继续验证受限站点、独立视频、iPad 真机和推送。

| 序号    | 模块与主要工作                                       | 关键交付与验证标准                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1.1** | **`@clipopo/shared` 契约升级**                       | 新增 `FolderPathSchema`（最多 3 层路径规范化与安全字符校验）、`ClipJobDto` / 租约 / 检查点契约、回收站 `deletedAt` 保留期契约、LWW 同步字段；同步更新 `docs/flows/`。                                                                                                                                                                                                                                                                         |
| **1.2** | **`capture-engine` + `clip-engine` 媒体锚点与对账**  | 实现清洗前 `<video>` / 白名单 `<iframe>` / 播放器预扫描与 `<figure data-clipopo-slot>` 保护，修复 `clip.ts` 顺序，实现清洗前后候选视频对账与缺失项明示，补齐小红书 Live Photo 顺序保真与抖音/B站/知乎/微信/V2EX/Linux.do 公开页适配。                                                                                                                                                                                                         |
| **1.3** | **`apps/server` 云控制面、多主机顺位队列与权威写入** | 扩展现有 `devices`（别名、`runner_enabled`、`runner_order` 与移除吊销）并新增 `clip_jobs`（含 `target_device_id`/`overwrite_doc_id`/`failed_device_ids`）、`clip_job_checkpoints`、`site_egress_policies` 与 `documents.folder_path` / 1 版正文回退快照迁移；实现任务提交（并发合并/再收藏询问/确认重抓）、按序主力→备用→云端派单、局部元数据/媒体 `syncSeq` 更新与 `baseVersion` 正文防覆写、短时 Blob 签名下载、30 天回收站与安全 Blob GC。 |
| **1.4** | **新增 `apps/cloud-runner` 独立进程**                | 搭建 Playwright Chromium 独立容器进程（纳入 `docker-compose.prod.yml` 同机隔离）；每任务独立上下文与资源限制；支持直连与静态住宅 IP 按站点配置出口；完成即删临时文件、失败短 TTL 清理；云端遇人机验证/登录墙暂停为 `waiting_human` 并保留标题与原链占位。                                                                                                                                                                                     |
| **1.5** | **`apps/desktop` 减法瘦身与文件夹升级**              | 移除本地清洗入口与清洗包依赖、未登录本地态、「仅本地隐私模式」开关、BYOK 密钥设置与 `bailian-defaults.ts` 硬编码密钥；对接服务端统一任务列表、LWW 同步、30 天回收站、侧边栏最多 3 层 `folderPath` 树与 `MdMirrorService` 物理子目录搬迁。                                                                                                                                                                                                     |
| **1.6** | **新增 `apps/mobile`（Expo Dev Build）**             | 跑通 Android 手机 + iPad 真机构建：登录、Android `ACTION_SEND` + iOS Share Extension 本地可靠入队秒返、多链接筛选、任务状态与完成推送、WebView 只读阅读器（含图片/Live Photo/视频占位卡片）、目录移动/标签/搜索/删除。                                                                                                                                                                                                                        |

**Phase 1 验收门禁**：

- 8 大必测公开站真实链接从手机分享提交 → 云端解析 → 手机与桌面双端打开阅读，按[验收标准](./code-structure-migration.md#16-手机分享与两端阅读)每类至少测 3 条、至少 2 条正文与媒体完整，小红书包含一条 Live Photo；
- 含多视频长文（如 `openai.com/zh-Hans-CN/index/meet-skydive/`）清洗前后视频锚点完整保留或缺失项明确标出，零静默丢内容；
- 全仓库 `pnpm check` 与桌面/手机构建全绿，无跨用户越权读写。

---

### Phase 2：双 Runner 协同接单 + 平台 Flash/Pro 网关与云端视频笔记

> **目标**：打通「在线电脑优先接单、休眠自动跨机转云续跑、云端遇验证转电脑人工过关」的双 Runner 协同，并上线无 BYOK 的平台 AI/ASR 网关、积分结算与独立视频云端笔记。

| 序号    | 模块与主要工作                               | 关键交付与验证标准                                                                                                                                                                                                                                                         |
| ------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **2.1** | **`DesktopRunner` 客户端接入与人机验证协同** | 桌面端接入 Phase 1.3 已建好的 `/v1/devices` 心跳/顺位管理与 `/v1/runner/jobs/*` 租约拉取，并提供防休眠与接单开关；多电脑按主力→备用顺位执行，休眠或失败自动顺延下一台及云端复用检查点；整条顺位均遇验证墙转入静默 `waiting_human` 后支持用户在手边电脑一键内置浏览器接管。 |
| **2.2** | **服务端平台 AI/ASR 网关与积分账本**         | 在 `apps/server` 接入 **Flash / Pro** 两档多模态模型与 ASR 代理接口；落地体验包发放、统一积分「执行前预留 → 按步结算 → 同一步去重」、实时成本展示与中止；超额/过期保留读与导出。                                                                                           |
| **2.3** | **独立视频云端笔记 & 静音演示视觉解释**      | 跑通跨机接力视频管线（Runner 下载/抽轻音频与关键帧 → 服务端 ASR 转写 + Flash/Pro 生成时间轴笔记、字幕与来源）；无语音演示视频自动抽帧调视觉模型生成可跳转原帧/时间点的笔记；超 120 分钟长视频入队前暂停确认；保留最近 1 版重抓回退快照（`G8`）。                           |

**2.1 实施进度**　[Mac 实测](../reviews/2026-12-30-public-capture.md)覆盖电脑直接接单、转云端接力和人工接管超时。V2EX 第 1 条由重新解析生成的覆盖任务完成，原任务仍在等待。第 2 条已由 Android 真机分享，在 Mac 常规启动后由用户手动验证、关页并继续采集，同一任务更新原占位，手机打开了正文。两条侧栏推广均已用新版清洗器回放验证。Linux.do 第 1 条关页后读取原标签，原任务完成并同步，Android 核对了正文和 4 张图。新版清洗器分段复测 3 篇 Linux.do 主帖和 2 篇 V2EX，11 张原图均入库并通过文件校验。

**2.2 实施进度**　已实现[单步云端分析和积分结算](../ai-credits.md)。用模拟供应商响应验证了接力复用、并发预留和两端中止。已使用隔离数据库完成桌面 FFmpeg、百炼实际转写及 Flash 图文总结联调，Pro 已单独验证。另用真实 PostgreSQL 和模拟供应商验证同一任务下两段音频分别结算，第二段失败退回，换机重试只结算一次。

**2.3 实施进度**　已接入[独立视频采集与接力](../flows/video-relay.mmd)、时长确认、服务端笔记和按需分析。用隔离服务验证了租约交接和重抓版本保护，用真实浏览器验证了字幕轨和无声视频取帧。普通分享只采集免费素材。付费分析单独确认。桌面和手机均可用已同步的材料总结，真机实测单帧 Flash 总结后重复打开没有新增扣分。

**2027-01-01 本机验收**　[阶段二复测](../reviews/2026-12-30-public-capture.md#阶段二复测--2027-01-01)已覆盖下列三项。真实服务端和 PostgreSQL 配合受控时钟，主力电脑、备用电脑和云端依次接手同一任务，复用已核验的字幕和画面。另测分段转写失败换机重试，每段只结算一次。受限任务由用户在 Mac 主动接管并确认继续，V2EX 第 2 条和 Linux.do 第 1 条均在原任务保存。

Android 13 真机分别分享抖音、小红书、B 站和 YouTube 链接，四站均生成带画面时间点的服务端笔记。B 站第 1 条和合成静音片在手机内验证前跳和回跳，小红书和 YouTube 原片验证地址过期后重新定位。静音片可免费抽帧，用户确认总结时才调用视觉模型。

**独立统计**　1.6.5 的 25 条公开链接纯云端完整率仍未达标。四站时间轴包含缺字幕、原片未上云和额外短片的情况。物理双机休眠、生产 COS 和 iPad 真机仍待验证。

**Phase 2 验收门禁**：

- 模拟电脑下载/抓完检查点后断网休眠，验证云端自动接棒复用已完成步骤且不重复扣费；
- 模拟云端触发验证码通知在线电脑内置浏览器接管通过；
- 抖音/小红书/B站/YouTube 独立视频从手机分享生成带时间轴的云端视频笔记，静音演示视频支持帧时间点跳转。

---

### Phase 3：`packages/agent-core` 智能体全能力上线（复杂页编排 + 整理 + 问答）

> **目标**：上线共享 TS 智能体内核，让用户在复杂网页、目录批量整理和全库问答三大场景获得高度自主但边界受控的 AI 能力。

| 序号    | 模块与主要工作                                       | 关键交付与验证标准                                                                                                                                                                                                                                                                                      |
| ------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **3.1** | **新增 `packages/agent-core`（Vercel AI SDK 适配）** | 封装 `ai` SDK（兼容 `Zod 4.6` + `TS 6.0`），定义 `BrowserSessionPort`、`MediaProbePort`、`WorkspaceStorePort` 抽象端口；所有推理经 `apps/server` 平台网关走 Flash/Pro 计费与熔断（6 步 + 时间 + 费用）。                                                                                                |
| **3.2** | **手动唤起复杂页 AI 编排与规则沉淀**                 | 在桌面与云端 Runner 落地 `CapturePageSession` + 正交侦察探针（编号 DOM 摘要、局部 HTML 审查、局部截图、网络媒体流检索、`probe_media_url`）；支持用户手动触发「AI 精细解析」或附带自然语言指令剪藏（如“只提取演示视频”）；经验证的站点修复进入审核制公共规则候选池，本地仅临时覆盖失效的同版本官方规则。 |
| **3.3** | **自动归档与批量预览整理（`ActionProposal`）**       | 服务端实现新剪藏低风险自动归入**已有**目录/标签；实现「整理最近 N 篇」持久化提案卡片（按目录分组、单篇剔除、差异查看、部分失败保留成功项并支持重试或整批撤销）；严守首期不改写正文底线。                                                                                                                |
| **3.4** | **服务端标题分段 FTS 知识库问答（桌面 + 手机）**     | 服务端建立 Markdown 标题分段 FTS 索引；桌面复用可调宽右侧栏切换「文档信息 / AI 助手」，手机提供会话页；默认范围当前文档（可扩展目录/全库），强制引用来源或明示证据不足与已查范围，总结一键「保存为笔记」，支持会话可选同步。                                                                            |

**Phase 3 验收门禁**：

- 用真实复杂多视频/非标播放器页面验证手动唤起 Capture Agent 在 6 步内定位媒体并交由确定性工具验证落盘；
- 注入恶意网页 Prompt 回归测试，确认 Capture 工具集零越权写库/导出可能；
- 批量整理 100 篇模拟中断在第 61 篇，验证前 60 篇状态一致且支持单篇重试或整批撤销；
- 桌面端 UI 严格通过 `visual-spec.md` 双主题、无障碍与 `renderer-styles.test.ts` 对比度测试。

---

### Phase 4：明确延后的后续演进项（严防首期范围蔓延）

以下能力均已在架构上预留扩展点，待 Phase 1–3 核心闭环稳定后再按数据反馈迭代：

1. **媒体语义自动三级分类（`Q4`）**：自动识别演示型视频（原位如图片播放）、知识型视频（自动转写总结为折叠笔记）、纯装饰性视频（自动忽略）。
2. **完整视频理解模型（`E10`）**：在「重新解析完整视频」中引入原生视频理解模型，超越纯字幕文字理解。
3. **手机端 5 分钟隔离云会话过人机验证（`C2 / C3`）**：基于 Xvfb + noVNC/WebRTC 为无电脑用户提供短时远程验证窗，闲置 5 分钟销毁。
4. **浏览器插件与逐站授权云端登录态（`C5 / C6 / C7`）**：优先推出桌面浏览器插件补齐需登录/付费页面的单页采集，再评估高安全等级的逐站云端授权托管。
5. **可选语义向量混合检索**：当用户文档量增长至万篇级、多路 FTS 召回遇到瓶颈时，在现有 `LibrarySearchPort` 下平滑挂载向量混合召回。

---

## 四、进入 Phase 1 编码前的外部资源准备清单

正式开工前仅需确认以下 4 项基础设施准备（均不影响今天启动 Phase 1.1–1.2 共享契约与清洗内核编码）：

1. **静态住宅 IP 代理**：准备 1 组可接入 HTTP/SOCKS5 的静态住宅 IP（服务端环境变量配置，初期重点覆盖小红书、抖音、知乎等高风控公开页并记录指标）。
2. **私有腾讯云 COS 配置**：确认服务端拥有签名短时 GET 链接的权限（已具备基础 S3/COS SigV4 能力，见 `ADR-0009`）。
3. **平台 Flash / Pro 模型与 ASR 凭证**（Phase 2 前到位即可）：配置到 `apps/server` 生产/开发环境变量，客户端完全解耦。
4. **Expo 真机调试环境**（Phase 1.6 启动前）：Android 手机开启 USB 调试，iPad 准备 Apple ID / Developer 账号用于真机安装含 Share Extension 的 Expo Dev Build。
