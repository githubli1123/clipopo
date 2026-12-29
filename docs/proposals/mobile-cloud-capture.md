# 提案：手机-only 用户云端解析服务方案对比

- **日期**: 2026-12-23
- **状态**: 历史方案对比。当前执行边界以 [ADR-0012](../adr/0012-server-cleaning-and-workspace-boundaries.md) 和[四阶段路线图](./cloud-agent-mobile-roadmap.md)为准
- **关联**: ADR-0002（控制面 + 可插拔 runner）、ADR-0003（capture-engine 可移植性）、ADR-0007（视频本地 runner）

## 1. 背景与目标

目标用户：**只有手机、没有电脑**。期望流程：手机上分享/粘贴一个链接 → 云端完成抓取与解析 → 结果进入多端同步，手机上直接阅读。

现状盘点：

| 环节                | 位置                                                                         | 状态        |
| ------------------- | ---------------------------------------------------------------------------- | ----------- |
| DOM 清洗 → Markdown | `packages/clip-engine`，经 `/v1/clean` 在服务端执行                          | ✅ 就绪     |
| 站点规则分发        | `/v1/clip/site-specs`                                                        | ✅ 就绪     |
| Blob 存储（CAS）    | `/v1/blobs` + `CloudBlobStoragePort`                                         | ✅ 就绪     |
| 多端同步            | `/v1/sync/push` / `pull`，`CoreSyncEngine` 纯 TS                             | ✅ 就绪     |
| **抓取（capture）** | `apps/desktop/src/main`（Electron `BrowserWindow` 执行 capture-engine 脚本） | ❌ 仅桌面端 |
| **服务端主动抓取**  | 无 headless 浏览器 runner，`/v1/clean` 只清洗客户端送来的 HTML               | ❌ 缺失     |
| **视频解析**        | `apps/desktop/src/main/video`（yt-dlp / ffmpeg 本地执行，ADR-0007）          | ❌ 仅桌面端 |

关键事实：`capture-engine` 零 Electron/Node 依赖，ADR-0003 明确其可运行于 "Playwright runners"；ADR-0002 决策 3 明确 "keeping a cloud-hosted runner path compatible"。即云端抓取是**架构预留过的路径**，不是违例扩展。

## 2. 方案 A：云端 headless 抓取 runner

### 2.1 架构

```
手机 PWA ──提交 URL──▶ apps/server
                        │  新增 capture 任务队列
                        ▼
              新增 cloud runner（Playwright + headless Chromium）
                        │  执行 capture-engine mobile profile 快照脚本
                        ▼
              /v1/clean（clip-engine 清洗）──▶ 入库（documents + blobs）
                        │
                        ▼
              /v1/sync ──▶ 手机端 MarkdownReader 阅读
```

- 新增端点（示例）：`POST /v1/clip/capture`（提交 URL，创建任务）、`GET /v1/clip/capture/:id`（轮询状态）。
- runner 以独立进程/队列消费任务，执行 `MOBILE_CAPTURE_OPTIONS`（已内建：懒加载滚动、隐藏元素标注、视频保留、白名单 iframe）。
- 抓到的 HTML 走现有 `/v1/clean` 管线，**清洗逻辑零改动**。

### 2.2 覆盖面

- ✅ JS 渲染的动态页面（SPA、小红书、抖音图文页等需要执行脚本才能出内容的站点）
- ✅ 懒加载长文、画廊页（capture-engine 懒滚动脚本直接复用）
- ✅ 文章内嵌视频的占位与媒体清单（`media://` 契约不变）
- ⚠️ 云端视频下载：douyin 等 resolver 是纯 TS 可迁移，但完整视频管线（yt-dlp + ffmpeg + ASR）是 ADR-0007 的桌面本地决策，云端化是独立大项，**本方案不含**，降级为 ADR-0007 的 L4 元数据卡片

### 2.3 成本与风险

- **服务器成本**：每并发页面一个 Chromium 实例（约 200–500MB 内存），需要任务队列 + 并发上限；图片转存占带宽（现有两段式裁剪已缓解：只下载 `usedImages[]` 存活图片）
- **反爬风险**：云主机固定 IP 容易被站点风控（小红书/抖音尤甚），需要按站点降级策略（换 UA / 失败降级静态抓取 / 提示用户换端）
- **滥用风险**：服务变成代理抓取器，需要注册门槛（`REGISTRATION_INVITE_CODE` 已支持）+ 速率限制（auth 限流已就绪）
- **隐私语义变化**：`local_only` 的"内容不离开本机"承诺对云端抓取用户天然不成立（URL 必须上云），需要在产品层面明确这是另一种模式

### 2.4 工作量构成

1. 服务端 runner 进程 + 任务队列（Playwright 生命周期管理、超时、并发闸）
2. `/v1/clip/capture` 端点 + 任务状态持久化（复用 PostgreSQL）
3. 手机客户端（H5/PWA：登录、提交 URL、任务列表、MarkdownReader 阅读）
4. 部署产物（Windows 云主机：NSSM 服务 + Playwright 浏览器安装 + 备份脚本）

## 3. 方案 B：服务端静态抓取

### 3.1 架构

```
手机端 ──提交 URL──▶ apps/server
                        │  新增服务端 fetch（静态 HTML）
                        ▼
              /v1/clean（现有管线）──▶ 入库 ──▶ /v1/sync
```

- 新增一个"URL → HTML"的服务端 fetch 步骤（UA 伪装、超时、大小上限），然后直接进 `/v1/clean`。
- capture-engine 不参与；不引入浏览器。

### 3.2 覆盖面

- ✅ 静态 HTML 页面：微信公众号文章、传统博客、新闻站、多数文档站
- ✅ 服务端可读出正文 `contentSelector` 规则命中的站点（SiteSpec 体系直接生效）
- ❌ JS 渲染的 SPA 页面（首屏 HTML 里没有正文）
- ❌ 懒加载图片画廊（图片属性里没有真实 URL）
- ❌ 反爬严格的站点（无浏览器指纹直接被拒）

### 3.3 成本与风险

- **服务器成本**：极低（一个 HTTP fetch，无浏览器常驻）
- **实现快、风险小**：不改任何现有契约，纯服务端新增一个内部函数 + 入口
- **体验断层**：动态页面一律失败，用户会感知"有的链接能存、有的不能"，需要清晰的失败文案与"桌面端可完整抓取"引导

## 4. 对比总表

| 维度                   | 方案 A：云端 headless               | 方案 B：静态抓取  |
| ---------------------- | ----------------------------------- | ----------------- |
| 动态页面（SPA/风控站） | ✅ 可覆盖                           | ❌ 不可           |
| 静态页面（微信文章等） | ✅                                  | ✅                |
| 懒加载图片             | ✅                                  | ❌                |
| 内嵌视频               | 占位卡片（完整视频另立项）          | 仅 URL 占位       |
| 服务器内存/算力        | 高（Chromium 常驻/按需拉起）        | 极低              |
| 反爬对抗难度           | 中（有真实浏览器指纹）              | 高（易被封）      |
| 对现有契约的改动       | 新增 runner + 端点，清洗/同步零改动 | 仅新增 fetch 步骤 |
| 与 ADR 一致性          | ADR-0002/0003 明确预留              | 天然兼容          |
| 手机客户端要求         | 相同（提交 URL + 阅读）             | 相同              |
| 失败模式               | 少而可恢复                          | 多（动态页全挂）  |

## 5. 建议：分阶段推进（B 是 A 的子集）

两条路径不互斥，B 的"URL → HTML"步骤本身就是 A 在静态站点的降级路径：

1. **阶段 1（方案 B）**：服务端静态 fetch + 现有 `/v1/clean`，手机 H5 最小闭环（提交 URL → 清洗入库 → 阅读）。同时验证产品需求真伪。
2. **阶段 2（方案 A）**：需求验证后上 Playwright runner，静态 fetch 保留为降级/低成本路径（站点匹配静态规则时跳过浏览器）。
3. **云端视频**：不纳入本提案，维持 ADR-0007 桌面本地决策；云端仅做元数据卡片（L4）。

手机客户端形态建议 H5/PWA 起步（最轻、可分享进站），小程序作为后续分发渠道另议。

## 6. 待决策点

1. 云端抓取的**配额模型**：免费用户每日抓取次数、是否复用邀请码注册
2. 云抓场景下**图片/媒体是否转存云端 CAS**（影响带宽与 `local_only` 语义边界）
3. 反爬失败时的**产品降级话术**与站点黑名单维护机制
4. runner 部署形态：与 `apps/server` 同机（简单）还是独立 `apps/cloud-runner` 进程（ADR-0002 决策 3 的原始设想）
