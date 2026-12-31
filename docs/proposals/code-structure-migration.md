# 代码结构重构与迁移实施方案

2026-12-29 · 旧版基线 `add34fa` · [ADR-0011](../adr/0011-cloud-control-plane-dual-runner-agent-and-mobile.md) · [ADR-0012](../adr/0012-server-cleaning-and-workspace-boundaries.md) · [ADR-0013](../adr/0013-multi-device-scheduling-and-cloud-authoritative-writes.md) · [四阶段路线图](./cloud-agent-mobile-roadmap.md)

首条要跑通的链路是手机分享一个公开链接，电脑关机，云端生成一篇带图文档，手机能打开，电脑上线后拉到同一个文档。先用这一条链路验证每次交接，再扩展到八类站点。每一步只引入该步实际使用的模块。

## 1. 新架构的执行边界

**所有新任务的网页正文都在 `apps/server` 清洗。** [ADR-0012](../adr/0012-server-cleaning-and-workspace-boundaries.md) 已确定这个分工。无论用户选电脑还是云端执行，首次剪藏、重新抓取和 AI 预览都使用同一条清洗路径。同步设置不参与选择。

```text
DesktopRunner 或 CloudRunner 采集 → Server 验证并保存快照 → Server 清洗和媒体对账
                                                     ↓
手机与电脑读取同一份文档 ← Server 提交文档与资源引用 ← Runner 按清单取回资源
```

跨机接力本来就要把快照交给服务端。把清洗留在 Runner 仍需上传快照，还要处理不同桌面版本的规则差异。服务端可以在原电脑休眠后继续清洗，代价是承担 DOM 解析开销。清洗失败时返回原因，不切回客户端重跑。

| 职责       | 保留与拆分                                                                                                                                              | 接入后移除                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 任务       | `apps/server/src/http.ts` 组装路由，在 `routes/`、`repositories/` 内沿用现有 Hono 和 Drizzle 分工。调度放在 `jobs/`                                     | 服务端接管对应任务后，删除桌面 `clip/clip-queue-service.ts`、`video/video-job-queue.ts` 中重复的派单和重试逻辑。保留本地文件导入所需执行能力 |
| 采集       | 桌面保留 `clip/electron-capturer.ts`、浏览器会话和人工验证。云端在 `apps/cloud-runner` 用 Playwright 执行同一套 `packages/capture-engine` 脚本          | 1.5.3 已移除桌面 `ClipService`。桌面跟踪服务端任务，成功后拉取文档                                                                           |
| 清洗       | 保留 `packages/clip-engine` 和 `apps/server/src/routes/clip.ts`。队列和已有 `/v1/clean` 在服务端复用 `clipDocument` 与站点规则                          | 1.5.3 已删除桌面端清洗分支和清洗包依赖。CloudRunner 从第一版起就不导入清洗包                                                                 |
| 写入与同步 | 保留 `apps/server/src/repositories/pg-document-repository.ts` 的用户隔离、事务和游标。桌面 SQLite、CAS、搜索和 `mirror/md-mirror.ts` 继续服务读取和导出 | 1.5.2 已移除撤云、自动冲突副本和后台推送。旧安装仅通过文件交换                                                                               |
| 视频与 AI  | 保留桌面 `video/resolvers/`、`ffmpeg-service.ts`、`ytdlp-service.ts` 和 `packages/core/src/video/` 纯函数。服务端负责付费调用                           | 1.5.4 已撤下桌面 BYOK 配置、`video/bailian-defaults.ts` 和客户端直连供应商的调用点。保留采集预设、工具链及登录令牌存储                       |
| 客户端     | 保留桌面阅读器、编辑器、内置浏览器、诊断和更新。手机在 `apps/mobile` 使用共享契约和独立的原生分享入口                                                   | 1.5.4 已移除未登录工作区、仅本地开关及其 IPC。手机不依赖 Electron 或桌面源文件                                                               |

## 2. Phase 1.1 共享契约

本步已在 [共享包](../../packages/shared/src/index.ts) 定义[任务与检查点](../flows/cloud-clip-job.mmd)和[文档同步](../flows/document-sync-lww.mmd)所需的数据结构。数据库迁移、接口、执行器和桌面行为在后续步骤接入。

| 文件                                   | 改动                                                                                                                                                             | 验收                                                                       |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `folder-path.ts`、`document.ts`        | 同一份 `FolderPathSchema` 用于推送和拉取。按段整理空白、统一 Unicode 表示，使用相对路径，最多三层。省略字段表示本次未指定，`null` 表示移出目录                   | 中文路径往返一致。绝对路径、空段、穿越、非法字符和 Windows 保留名被拒绝    |
| `document.ts`                          | 提取云文档和推送回执共用的写入字段。按用户内的 `syncSeq` 比较同一文档的提交顺序，`version` 表示文档版本，`updatedAt` 用于展示。由 `deletedAt` 推导 30 天到期时间 | 设备时钟不决定先后。相同序号不重复应用。未删除的文档没有回收期限           |
| `clip-job.ts`                          | 定义提交、任务状态、租约和分步骤检查点。任务归属由服务端确定。再次收藏返回 `DUPLICATE_BOOKMARK` 和已有文档 ID                                                    | 用户提交不能指定任务归属或结果。换机重新派租约后，已完成的产物仍归同一任务 |
| `index.ts`、`*.test.ts`、`docs/flows/` | 由包入口导出并验证。新增目标流程，保留当前运行流程供对照                                                                                                         | 任务、回收站和目录契约测试通过，现有调用方仍能构建                         |

**两个需要区分的标识**

- 每次派单产生新的 `leaseId`，续租只更新到期时间。同一台机器重新领取任务也要换租约。服务端在写入时核对当前租约，过期结果不能覆盖接力机器的结果。
- 检查点按任务和步骤定位。整页快照只存一次。媒体步骤带上该快照里的 `mediaId`，例如 `transcript:m2` 和 `transcript:m5`。同一步重试沿用原标识，换租约不改变计费标识。

**文章视频按需处理**。保存文章先保留原位卡片、封面和来源。归档文件、保存文章或只总结正文均不自动触发视频转写。用户让 AI 解释第二个视频时，只选择该视频，优先复用已有字幕。独立视频链接继续走视频笔记流程。

### 已完成的工程边界调整

[工程规则](../../AGENTS.md)规定每个宿主的依赖白名单。[ESLint](../../eslint.config.mjs) 与[反向测试](../../scripts/workspace-boundaries.test.mjs)随 `pnpm check` 执行。Markdown 图片链接替换已移入 `packages/shared/src/media-uri.ts`，桌面镜像和媒体修复无需导入正文清洗包。浏览器脚本测试单独使用测试依赖构造 DOM。

## 3. Phase 1 的接入顺序

### 1.2 媒体锚点与桌面归档（已实施）

1. [采集脚本](../../packages/capture-engine/src/snapshot-collector.ts)把浏览器中的真实地址、封面、尺寸、时长和播放属性写到快照副本。脚本保留白名单播放器，并支持延迟加载的 iframe。
2. [清洗管线](../../packages/clip-engine/src/clip.ts)先让站点适配器还原内容、排除规则指定的噪声，再由 [media-slots.ts](../../packages/clip-engine/src/pipeline/media-slots.ts) 记录候选并原位放置锚点。通用提取独立扫描快照，站点提取失败时不沿用上次尝试的清单。
3. Defuddle 会去掉自定义属性。[media-pass.ts](../../packages/clip-engine/src/pipeline/media-pass.ts) 在普通图片筛选前查找槽位属性或临时图片地址，按正文顺序分配最终编号，再核对缺失项。对账结果见[产品规范](../spec.md#2-网页抓取与清洗)。桌面诊断用 `MEDIA_SLOTS_MISSING` 标记部分丢失，只在诊断摘要里记录数量和位置。
4. [文章回填](../../apps/desktop/src/main/video/remote-video-embedded.ts)按 `docId` 和 `mediaId` 归档。预设和 `forceArchive` 不授权视频分析。独立 `video_note` 的初始占位笔记仍可补全，已编辑的笔记保留原样。用户通过 AI 指定文章内视频的入口留在后续 Agent 阶段。

[清洗回归测试](../../packages/clip-engine/src/media-slots.test.ts)覆盖两条路径、规则失败后重试通用提取、同一地址出现六次时丢失第 2 和第 5 项、混排图文及小红书实况图。[桌面回填测试](../../apps/desktop/src/main/video/remote-video-runner.test.ts)验证普通剪藏、手动归档和重复归档保持正文不变，独立视频笔记仍可生成。

### 1.3 服务端先完成一次入库（已实施，含多主机顺位与云端权威写入）

1. 在 `apps/server/src/db/schema.ts` 和 `apps/server/drizzle/` 扩展现有 `devices`（设备别名、`runner_enabled`、`runner_order`）和 `documents`（`folder_path`、最近 1 份 `previous_snapshot`），并新增 `clip_jobs`（含 `target_device_id`、`overwrite_doc_id`、`failed_device_ids`）、`clip_job_checkpoints`（联合主键 `(job_id, step_key)`）及 `site_egress_policies`。保留 `documents` 已有的联合主键、`sync_seq`、`deleted_at`，复用现有用户和设备身份。
2. 在 `routes/devices.ts` 和 `routes/clip-jobs.ts` 落实多主机生命周期与领单调度：支持设备列表/改名/心跳/调整顺位与接单开关/移除吊销（吊销立即失效鉴权并释放活跃租约）；提交任务规范化 URL 后区分并发重复合并、再次收藏 `DUPLICATE_BOOKMARK` 与确认重抓 `overwriteDocId`；领单支持「`targetDeviceId` 锁死单机 > 在线桌面按 `runner_order`（主力 `#1` → 备用 `#2`）+ `15s` 短认领保护窗 + 跳过离线与 `failed_device_ids` > `CloudRunner` 兜底」，未锁死单机遇门禁或失败先顺延下一台，整条链受限才进静默 `waiting_human`；先用固定快照打通提交检查点、服务端调用 `clipDocument`、写文档（含降级状态与 `<= 25 MiB` 云端资源核验）和任务完成同事务提交。
3. 在 `repositories/pg-document-repository.ts` 和 `routes/sync.ts` 落实云端权威写入：元数据（`folderPath` 三态、`tags`）、按 `mediaId` 增量更新清单与显式恢复按 `syncSeq` 局部提交且不覆盖正文；正文（`contentMd`）保存保留 `baseVersion` 校验防止过期草稿静默覆写云端（覆盖前支持保存 1 份回退快照），并在 Phase 1.5 退役桌面端自动生成冲突副本的行为；软删文档拒绝普通编辑与迟到媒体回填（`DOCUMENT_DELETED`），仅 30 天内显式恢复可清除删除标记。
4. 在 `routes/blobs.ts` 校验归属后发短时下载地址（S3/COS 预签名并兼容本地磁盘存储适配器）。过期清理硬删超期回收站文档，并核查存活文档、未到期回收站、活跃任务暂存和有效检查点四处引用，仅回收零引用孤儿 Blob。

验收用 `apps/server/src/server.integration.test.ts` 覆盖两账号隔离、并发合并与 `DUPLICATE_BOOKMARK`/重抓、同账号多台电脑主力优先防抢单/离线与失败自动顺延/单机锁死/移除设备立即释放租约、过期租约拒绝旧 `leaseId` 与复用检查点、重复完成幂等、局部元数据与 `baseVersion` 正文校验、软删防复活与 30 天内恢复、共用附件过期 GC 安全，以及完成后 `/v1/sync/pull` 拉到同一文档。先跑通这一闭环，再接真实浏览器。

### 1.4 云端抓取公开页面（已实施）

1. 将与浏览器宿主无关的 SPA 就绪、预算化懒滚动、网络活动追踪与 URL 安全判定统一提升至 `packages/capture-engine`，供桌面端与云端 Runner 共用，避免重复实现并保持 ESLint 依赖边界。
2. 在 `apps/server/src/routes/runner-job-blobs.ts` 补齐面向 Runner 令牌与活跃 `leaseId` 的站点规则拉取（`GET /v1/runner/jobs/site-specs`）及 `<= 25 MiB` 媒体 Blob 查重/上传接口（`POST /:jobId/blobs/check`、`PUT /:jobId/blobs/:hash`），过期或错配租约一律返回 `409 CONFLICT`。
3. 按现有 ESLint 边界新增独立应用 `apps/cloud-runner`（零导入 `@clipopo/clip-engine` 与 `@clipopo/site-specs`）：以 Playwright Chromium 按任务创建独立隔离上下文并限制资源、执行 DNS 解析级 SSRF 与单标签内网域名拦截、按服务端 `egress` 策略切换直连或静态住宅代理（缺配即快速失败不泄露直连）、周期续租并在受限/验证码/登录墙页面直接回报 `waiting_human`（保留标题与来源）、检测到已有已验证 `media_manifest` 检查点时跳过网页重抓直接续跑媒体归档，完成后即删临时目录、失败仅保留短 TTL 清理标记。
4. 新增 `Dockerfile.cloud-runner` 并在 `docker-compose.prod.yml` 落地同机容器与网络隔离（`postgres` 置于 `db_net` 内部网，与 `cloud-runner` 零 L3 互通），同步更新 `deploy/prod.env.example`、`.env.example` 与 `docs/deploy-vps.md`。

验收通过 `apps/cloud-runner` 真实无头 Playwright Chromium 集成测试（公开图文与封面上传并即删临时目录、挑战页/登录墙进入 `waiting_human` 保留标题与来源、携带已验证检查点续跑 0 次重开页面、SSRF 拦截）及 `apps/server` 真实 PostgreSQL 集成测试（离线桌面下 `CloudRunner` 查重上传 Blob、同事务入库并经短时签名链接回读）。

### 1.5 桌面切换到服务端写入（已实施）

- **1.5.1（已实施）**：
  - 完成桌面 SQLite `folder_path` 存储与 `CoreSyncEngine` 同步字段透传，升级 `MdMirrorService` 按 `folderPath`（最多 3 层）组织物理子目录并在移动/删除后保持相对 `assets/` 链接有效、清理空管理目录。
  - 新增标准可往返 Markdown 导出（`main/transfer/markdown-export.ts`，含完整 YAML Frontmatter、多级目录与本地附件校验）与 Markdown 文件夹/单文件导入（`main/transfer/markdown-import.ts`，兼容本应用导出、Obsidian 双链图片与 Notion 相对图片；超过 3 层的子文件夹自动迁移归入第 3 层目录并校验路径隔离）。
  - 该阶段的旧记录备份与清空入口已随[全新安装](#5-全新安装与文件交换)移除。
- **1.5.2（已实施）**
  - 桌面提交变更后按账号拉取并更新 SQLite 缓存和镜像。删除旧推送队列和冲突副本生成逻辑。断网时只能浏览已缓存内容。
  - 编辑器保留开始编辑时的版本号。冲突时可另存或确认覆盖刚查看的云端版本，覆盖后可回退。目录、标签和媒体分别更新。大视频只在下载设备保留本地映射。
  - 侧栏按文档路径形成最多三层目录，最后一篇移走后空目录自动消失。回收站保留 30 天。
- **1.5.3（已实施）**
  - 桌面网页和全文重抓统一提交至 `/v1/clip-jobs`。2.1 起桌面提交时指定本机，手机分享网页默认按顺位自动分配。任务按账号分页读取，活跃任务移出首页后仍按 ID 跟踪。
  - 发现已收藏链接时，用户可打开原文，或用 `overwriteDocId` 明确覆盖，或用 `saveAsNew` 另存一篇。覆盖保留目录、标签和一版快照。批量提交仅保留失败链接供重试。
  - 补抓缺图只对已有内容补充附件，保留本机浏览器和媒体工具。独立视频入口及本地视频导入仍使用视频任务。
- **1.5.4（已实施）**
  - 未登录时只开放登录、注册与本安装中保存的账号档案。会话失效后，未保存草稿仅能回到同一账号恢复。
  - 移除同步策略和供应商配置。删除桌面直连、内置密钥和密钥表单。保留视频采集预设、工具链检测、代理、已有字幕及无时间轴时的可用预览帧。
  - 镜像路径仅在本机配置。设置页提示避免多台电脑共用网盘中的同一目录。

验收覆盖源数据保留、导出到新工作区再导入、超 3 层目录归并、新建、编辑、移动、删除、恢复、切换账号与离线读取。桌面 UI 按仓库视觉规范验证双主题、键盘、紧凑窗口和缩放。

### 1.6 手机分享与两端阅读

1.6.1 已将多链接提取函数和对应测试移到 `packages/shared/src/clip-urls.ts` 与 `clip-urls.test.ts`。桌面剪藏弹窗使用同一入口，展示标题留在桌面。

1.6.2 已新增 `apps/mobile`。登录信息保存在系统安全存储。支持在应用内粘贴文字、选择链接、查看已收藏文档或确认覆盖、按页跟踪任务。手机读取同一账号的云端资料，支持搜索、三层目录、标签、软删和恢复。正文只读，未上云的媒体标明原因。

1.6.3 已接入 [Android 和 iOS 系统分享](../flows/mobile-share.mmd)。单链接保存在本机队列并安排后台提交后返回，多链接先选取。重复链接和未确认记录显示在任务页，重新抓取必须确认。

1.6.4 已接入 Expo 任务通知。推送默认关闭，在任务页授权。数据库和模拟推送服务已验证订阅隔离、状态变化、设备撤销和回执处理。模拟器验证了缺少项目配置时的提示。真机配置和验证步骤见[手机端说明](../../apps/mobile/README.md#任务通知)。

1.6.5 [公开站点首轮验收](../reviews/2026-12-30-public-capture.md)已在 Android 真机提交 25 条。已修复公众号漏图与多视频长文误报。9 条受限，9 条独立视频排队，iPad 真机签名和推送尚待验证。

验收标准要求 Android 手机和 iPad 各跑一轮分享、回到原应用、任务完成通知、阅读与目录移动。按站点记录样本数、正文和媒体完整数、受限数、失败数。电脑上线后核对文档 ID 和媒体顺序。抖音、小红书、哔哩哔哩、YouTube、微信公众号、知乎、V2EX 和 Linux.do 各测至少 3 条公开链接，每类至少 2 条正文与媒体均完整。小红书覆盖 Live Photo，另测一篇多视频长文。受限进入 `waiting_human`、失败及内容不完整分别计数，任何样本都不能静默丢失媒体。

### 2.1 桌面接单、顺位和人工接管（已实施）

[桌面执行器](../../apps/desktop/src/main/clip/desktop-runner.ts)每 20 秒报告在线状态，空闲时每 3 秒查询网页任务，每台电脑一次处理一篇。快照交给服务端清洗。接力时复用已经确认的媒体清单。登录状态按服务器和账号隔离。用户在设置中调整顺位、关闭接单、移除设备或为本机开启采集期间防休眠。

[网页流程](../flows/cloud-clip-job.mmd)区分自动任务和用户主动接管。遇到验证页时只展示标题、来源和待验证提示。用户点击后才在本机打开内置浏览器。人工接管 10 分钟后到期，过期、移交或取消后不能继续提交旧结果。

macOS 同机双客户端联调时，在服务端确认公众号文章快照后关闭主力客户端。备用客户端接到 12 张图的清单后移除该设备，CloudRunner 复用清单并保存 12 张图。全程只提交一次网页快照。物理双机休眠和真实站点交互验证待测。

### 2.2 平台图文总结、语音转写与积分账本（已实施，待真实供应商联调）

[服务端网关](../../apps/server/src/ai/gateway.ts)接收本账号独立视频任务的明确请求，处理 Flash / Pro 图文总结或按媒体转写音频。[积分账本](../../apps/server/src/credits/ledger.ts)按账号核对可用额度，按任务、步骤和媒体去重。服务端接手时清除旧租约。成功后将扣分和检查点一起保存，重新领单可复用。失败、超时或中止只退回当前预留。

桌面和手机可查看进度并中止。使用模拟供应商响应、真实 PostgreSQL、macOS 客户端、Android 和 iPad 模拟器核对计费与退回。[配置和调用说明](../ai-credits.md)列出模型和单价设置。当前从服务端接口发起单步分析，独立视频自动生成笔记留到 2.3。

## 4. 后续阶段与切换条件

| 阶段        | 文件与职责                                                                                                          | 完成条件                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 2 双 Runner | 2.1 已支持网页接力。2.2 已接入服务端分析与积分，待供应商联调。2.3 接入跨机视频处理与云端视频笔记                    | 模拟双电脑主力休眠顺延备用与云端接力。一个任务里的两个视频各自续跑，同一转写重试只结算一次 |
| 3 Agent     | 有实际调用方时再建 `packages/agent-core`，由 Runner 提供浏览器操作，`apps/server/src/` 承担推理、全文检索和提案提交 | 普通剪藏不调用 Agent。问答能定位来源，批量移动可预览、重试和撤销                           |
| 4 演进      | 保留路线图中的语义分类、完整视频理解、远程验证和混合检索选项                                                        | 按使用数据决定是否启动，当前不建空包、占位接口或备用实现                                   |

## 5. 全新安装与文件交换

[旧流程图](../flows/article-clip-two-phase.mmd)仅用于解释升级前的版本。当前桌面代码使用[服务端任务流程](../flows/cloud-clip-job.mmd)。桌面包依赖和 ESLint 例外已经删除，边界测试也覆盖原文件路径。服务端失败时保留失败原因，不在本地生成文档。

本次切换从空库开始，历史阶段的升级步骤到此结束。旧安装保持独立，旧版用户按需导出 Markdown，不必清空任何记录。新版移除旧库转换、私有记录分类、备份清空凭据及对应界面和 IPC。

- 服务端首次安装在空 PostgreSQL 执行 `0000_clipopo.sql`，包含任务通知触发器和积分约束。启动和 `db:migrate` 会核对迁移记录与本版脚本的时间和哈希。关闭自动迁移时也要求已就绪。今后改表用 `pnpm --filter @clipopo/server db:generate` 追加脚本，审阅后在本系列库执行 `pnpm --filter @clipopo/server db:migrate`，不得改写已发布脚本。
- 桌面按实例使用独立的 `Clipopo Workspace` 目录，首次直接建 SQLite V7。登录档案、缓存和旧视频任务不会跨安装接续。仅恢复本次安装保存的会话和任务。账号或服务器切换会中止原工作区的传输。
- 仅在用户选择文件或文件夹后，才通过当前账号的正常写入流程导入 Markdown 和可读取的图片。导出只读本安装当前账号的非回收站缓存。文件交换无法恢复账号、积分、任务、历史版本或完整音视频归档。新旧服务并行部署和操作步骤见[部署指南](../deploy-vps.md)。

每步运行 `pnpm check`。改桌面后追加构建和相应场景验证。结构整理与功能切换分开提交。
