# Clipopo 工程演进与更新日志

本文件按阶段里程碑记录 `clipopo` 的工程基建、架构演进与核心业务变更，并与 [spec.md](./spec.md)、[adr/README.md](./adr/README.md) 及 [flows/README.md](./flows/README.md) 配套，用于工程复盘、遗留债追踪与多 Agent 协作交接。

- **维护约定**：每个任务完成时将增量改动记入下方 `## Unreleased`；当一个里程碑收口时，将 `Unreleased` 归档为新的倒序编号章节 `## Stage N: ...`。

---

## Unreleased

本次阶段二的接管、独立视频、转写和手机阅读改动已完成本机验收，详见 [Stage 6](#stage-6-阶段二本机验收-2027-01-01)。

### 桌面版 0.1.6

- 桌面版本从 0.1.5 升至 0.1.6。旧版私有资料需要先导出 Markdown，再在新版登录后导入。已在使用新工作区的用户可继续使用原账号。
- [打包与发布说明](desktop-packaging.md#签名与上传到腾讯云-cos)补充了私有 COS 的安装包上传、签名更新和线上版本核对命令。生产服务由服务器管理员单独升级。

### 桌面数据保护、任务反馈和文件交换

- 未保存的编辑在本机按服务器和账号保存，可复制或另存。重抓保护已编辑正文，视频默认副本，显式覆盖保留一版快照。视频同批去重，已有收藏可打开、另存、覆盖。
- 管理原片区分本机释放和云端移除，服务端校验原片哈希与来源。已归档的内嵌视频可播放，归档失败展示原因。普通网页任务失败可查看服务端诊断，移除同次失败后重启不会再出现。
- Markdown 导入保留未导入附件的原链接，设置中按文件列出原因。导出与镜像保留 Live Photo 的动态片段。

### 云端剪藏健康检查

- 修复生产环境的 `cloud-runner` 无法写入心跳文件和任务临时目录的问题。每次挂载内存盘时，Docker 都会把目录分配给容器内的 `node` 用户。已有部署只需重新创建 `cloud-runner` 容器。

### 云端剪藏镜像构建

- 构建 `cloud-runner` 时可用 `--build-arg PLAYWRIGHT_DOWNLOAD_HOST=镜像地址` 临时指定 Playwright 下载源。省略参数时沿用官方源。参见[部署指南](./deploy-vps.md#3-启动生产容器栈)。

### Mac 和 Windows 桌面安装包

- 桌面安装包集中到 `apps/desktop/dist/installers/`，自动更新 ZIP、校验表和签名清单放在 `dist/updates/`。打包复用 `apps/desktop/.cache/`，结束后清理 `tmp/desktop/` 下的本次中间文件。签名、上传、启动验收和 GitHub Actions 已使用新路径，更新 ZIP 的文件名和云端路径保持不变。Windows 安装验收直接对照 ZIP 核验文件。
- 在 Mac 上运行 `pnpm package:desktop win32-x64` 会优先复用项目缓存中的 NSIS，自动指定配套资源目录。打包无需 Wine 或虚拟机，安装和卸载可在 Windows 真机测试。
- `pnpm package:desktop` 为 Apple 芯片和 Intel Mac 生成可拖入「应用程序」的 DMG，为 Windows x64 生成 NSIS 安装向导，同时保留三个平台的更新 ZIP。详见[安装和卸载说明](desktop-packaging.md#安装和卸载)。
- Windows 支持当前用户安装、开始菜单入口、可选桌面快捷方式、覆盖重装和系统卸载。卸载器与可替换的程序目录分开，卸载保留个人资料和导出文件。
- `pnpm smoke:desktop` 在 Mac 上验证 ZIP 和从 DMG 复制的应用。按需运行的 GitHub Actions 增加 Windows 安装、重装、启动、卸载和保留资料检查，提供安装包和 ZIP 供下载。
- Apple 芯片版已在本机启动，Intel 版已核对架构和临时签名。Windows 完整安装包在 x64 虚拟机的 Wine 环境下通过静默安装、覆盖重装、文件校验和卸载检查。快捷方式和卸载记录已清除，测试资料保留。Intel Mac 和 Windows 原生验收仍待执行。

### 桌面安装版登录地址

- 生产打包只从 `.env.prod` 提取两项公开 HTTPS 地址，安装版首次登录默认预填 `https://clipopo.gulpwarm.cn`，仍可改为自己的服务地址。已登录账号沿用原服务器，开发版仍读取项目 `.env`。登录与更新地址各自配置。

### 本机一键开发环境

- 新增 `pnpm dev`，按顺序准备开发配置、依赖、PostgreSQL、后端、网页抓取服务和桌面。根目录没有 `.env` 时自动生成独立开发密钥，已有文件保持原样。`pnpm dev:desktop` 仍能单独连接指定服务器。参见[运行说明](../README.md)。
- 本机一键启动只对本机 Docker 的 `clipopo_dev` 建库和执行迁移。旧库 `clipopo` 和自动化测试库 `clipopo_test` 独立保留。修正 Windows 抓取进程入口对路径分隔符的识别。
- `pnpm dev:stop` 或 `Ctrl+C` 停止本次服务，保留数据和预先运行的 PostgreSQL。macOS 实测从两种数据库状态启动、后端就绪、抓取轮询、桌面加载账号、重复启动拦截和停止。配置校验及停止命令测试纳入 `pnpm check`。

### 开发配置、云端部署与项目临时目录

- 开发桌面统一从 `pnpm dev:desktop` 启动。登录页默认地址可用命令行或根目录 `.env` 的 `CLIPOPO_SERVER_URL` 配置，已登录账号沿用保存的地址。开发版默认目录 `Clipopo Workspace-dev` 与安装版分开。移除固定的 local 和 cloud 启动命令，多开仍可自定义名字。
- 补齐开发、服务端私有选项和云端部署模板，将配置项核对纳入 `pnpm check`。开发抓取进程只从配置文件取抓取参数，部署容器跳过开发配置文件。新部署模板预填独立项目名和端口，默认关闭注册，数据库密码、JWT 密钥和抓取令牌需自行生成。已有配置不改写。
- 开发用 PostgreSQL 在 Compose 重新创建容器后只绑定本机。测试、桌面打包中间文件和开发抓取任务默认使用项目 `tmp/` 下的子目录。Git 和 Docker 排除 `tmp/` 和 `backups/`。参见[运行说明](../README.md)。
- 在隔离的 PostgreSQL、开发后端和桌面目录中完成注册、重启和抓取进程接单轮询。验证改默认地址后已登录账号仍连接原服务。另核对登录页的局域网地址与 HTTPS 域名、macOS Apple 芯片安装包启动和两份 Compose 配置，未部署到云端。

### 全新安装与 Markdown 文件交换

- 新后端从 `0000_clipopo` 建立当前 PostgreSQL 表、索引、积分约束和任务通知触发器。启动与手动迁移先核对版本记录，拒绝旧库和没有迁移记录的非空业务库。今后继续追加迁移。新旧部署须隔离数据库和附件，参见[部署指南](./deploy-vps.md)。
- 桌面使用独立的 `Clipopo Workspace`，空库直接建立 SQLite V7。移除旧私有文档分类、旧队列转换、旧同步状态、备份后清空及相关 IPC 和界面。原安装的登录资料、文件和历史任务留在原处。保留当前账号的离线阅读、版本冲突处理、回收站与单向镜像。移除“转为仅本地”的旧接口，电脑和手机移入回收站时都要核对文档版本。
- 保留标准 Markdown 文件和文件夹导入、目录导出及相对图片。导出缺附件提示不完整，切换工作区时停止传输。更新[跨端流程](./flows/document-sync-lww.mmd)和[桌面验收记录](./ui-roadmap.md)。
- 本机用临时 PostgreSQL 验证从空库启动、重启，以及拒绝由原六份脚本建立的测试库后原记录不变。macOS Electron 验证两个独立账号手动传递带图笔记，复核中文目录、正文、标签和图片字节，另测 Apple 芯片打包启动。Compose 仅检查配置，未部署到 VPS。

### Phase 2.2 · 转写失败与积分退回

- 修复百炼整批任务显示成功时，服务端可能把单个失败文件当作成功结果扣分的问题。每次只提交一段音频，文件状态缺失、失败、带错误码或返回多份结果时，保留原音频并退回本步预留。未识别到人声和服务商无法下载音频时，任务详情分别说明原因。
- 用 PostgreSQL 和模拟响应[验证 7 种异常](./ai-credits.md)。失败后未扣分，重试成功并重复请求同一步只扣一次。

### 手机端 · 实况图连续播放与重播

- 修复多张实况图连续播放时，之前的播放器仍占用解码资源、后续视频可能卡住或无法播放的问题。有封面的实况图播完后恢复静图，可以再次点击播放。
- 修复 iPad 阅读页未执行播放脚本的问题。[复测记录](./reviews/2026-12-30-public-capture.md)中，Android 13 真机播完了 28 张实况图和一段 30 秒普通视频，之前无法播放的第 11 张也能重播。iPad 模拟器抽测 2 张，各播放两次，均回到封面。

### Phase 2.2 · 云端图文总结、语音转写和任务积分

- [服务端](./ai-credits.md)支持按媒体请求 Flash / Pro 总结或百炼转写。新增账号体验积分和按任务步骤去重的账本。先预留，成功后保存结果并按实际用量结算，失败、超时或中止退回当前预留。积分用完或到期后仍可阅读和导出。
- 桌面与手机任务详情展示当前服务、预估、预留和已消耗积分，可中止处理。普通文章剪藏和视频归档不会调用分析。独立视频接力进展见 [Stage 6](#stage-6-阶段二本机验收-2027-01-01)。
- 真实 PostgreSQL 配合模拟供应商验证跨账号隔离、并发预留、跨租约复用、退回、超时和迟到响应。在 macOS Electron、Android 真机和模拟器、iPad 模拟器分别中止任务，确认预留 9 分退回、已消耗 2 分不变。Android 13 真机和 iPad 模拟器重启应用后显示的积分与服务端一致。后续已完成[真实供应商接口联调](./ai-credits.md)，iPad 真机仍待验收。
- [阅读与导出验收](./ai-credits.md)覆盖积分耗尽、尚有余额但已过期两种情况。使用全新桌面缓存拉取历史笔记，导出后正文、表格、目录、标签和图片均完整。

### Phase 2.2 · 服务端凭证隔离

- Compose 仅传入 CloudRunner 需要的配置，避免把供应商密钥、数据库密码和 JWT 密钥交给抓取容器。Docker 构建排除子项目的本机环境文件。Nginx 模板给云端分析步骤单独留足响应时间。

### Phase 2.1 · 手机按需播放实况图

- 手机阅读有封面的实况图时先显示静图，点播放再加载视频。普通视频和音频保留原来的预加载方式。[安卓模拟器逐段播放和 iPad 模拟器抽测](./reviews/2026-12-30-public-capture.md)通过。

### Phase 2.1 · 媒体缺失提示与实况图补抓

- 云端保存内嵌播放器封面，封面下载失败会标明缺失。云端和桌面均保留缺少视频地址的提示，动态地址返回静图时不再当作视频。桌面收到空文件时按下载失败处理。
- 桌面区分「补抓缺失图片」和「重新采集网页」。有动态地址的实况图可补抓视频，正文无变化时只提交附件。服务端核对静图与动态片段都已存好才标记补抓完整。重新采集时会说明本机使用内置浏览器的登录状态、云端负责提取正文。
- [小红书云端复测和桌面补抓联调](./reviews/2026-12-30-public-capture.md)。云端单独重抓的 3 条链接仍需登录。用本地样本验证了补抓后原位播放和保留批注。

### Phase 2.1 · 受限网页复测与小红书实况图

- 修复小红书部分视频只保存封面、实况图只保存静图的问题。网页标明是实况图但缺少动态地址时，保留实况图的位置。云端缺少动态地址或下载失败时标明媒体保存失败。
- [桌面复测 9 条首轮受限链接](./reviews/2026-12-30-public-capture.md)。小红书 3 篇重抓后保留 28 张实况图和 1 段视频。V2EX、Linux.do 共 6 条静默等待验证。iPad 模拟器抽测实况图原位播放，并复查之前修复的 7 篇文章。

### Phase 2.1 · 设备管理与主动接管

- 「设置 → 我的设备与接单顺位」支持查看在线状态、改名、上下调整电脑顺位、单独开关接单、移除其他设备和为本机开启采集期间防休眠。重新登录保留设备别名。取消移除和关闭设置时恢复键盘焦点。
- 受限任务保留标题与来源。用户点「去验证接管」才打开内置浏览器，验证后可在 10 分钟内继续采集。空闲查询与接管同时发生时等待查询结果。切换账号后不能重开旧验证页。
- 视频封面或 Live Photo 动图下载失败时保留失败标记。本机已有大视频也不能掩盖封面失败。服务端只把已核实的附件标为已归档。
- 同一台 Mac 上两个桌面客户端与 CloudRunner 联调。用测试网页验证了登录和验证提示、主动接管及原文档更新。用真实公众号文章验证了主力退出、备用接手、移除备用后云端接续，网页快照提交一次，12 张图片全部保存。

### Phase 2.1 · 电脑后台接单与媒体接力

- 登录后每 20 秒报告在线状态，单台电脑一次处理一篇网页。桌面发起和重抓默认指定本机，关停接单时明确报错。自动任务按服务器顺位分配。切换账号停止旧任务、关闭旧标签，内置浏览器网站登录状态按服务器与账号隔离，升级后可能需重新登录网站。
- 后台遇到登录、订阅和验证页只报告原因。网页快照只交服务端清洗，有服务端确认的媒体清单时从附件继续。分块下载按视频预设执行，25 MiB 以内使用任务授权上传，更大的文件只保留本机映射。失败保留阶段和错误码 15 分钟，每分钟清理，不保留网页内容或链接。

### Phase 2.1 · 电脑接单与人工接管的服务端规则

- 主力电脑报告执行失败后，未指定设备的任务能顺延。移除电脑与释放任务同时生效。明确指定已移除电脑的任务提示重新提交，禁止自动换机。移除后再次登录会获得新设备 ID。
- 手机不能领取电脑任务或替另一台电脑申请人工接管。人工验证限时 10 分钟，不可续期。即使没有新任务，刷新列表或详情也能看到超时任务回到待验证。用 PostgreSQL 验证顺延、关停、移除和接管超时。

### Phase 1.6.5 · 公开站点首轮验收与正文媒体修复

- [Android 真机提交 25 条公开链接](./reviews/2026-12-30-public-capture.md)，首轮 6 条完整、1 条漏图、9 条受限、9 条视频排队。iPad 真机和推送待测。
- 保留微信公众号纯图片标题里的图片，避免相邻截图被当成重复内容。OpenAI 长文不再把作者栏后的推荐视频算入正文缺失。修复后重新抓取 7 篇，桌面核对 92 张图片和 5 个嵌入播放器通过。

### Phase 1.6.4 · 手机任务通知

- 在任务页点铃铛开启或关闭本机通知。剪藏完成、失败或需电脑验证时发送固定提醒。点开后用当前登录账号查询任务，通知不含标题、正文或网址。
- 服务端通过迁移 `0004_mobile_push` 保存订阅并随任务状态变更安排推送。退出、设备移除、会话过期或 Expo 报告设备失效会清理订阅。投递失败不改变任务结果。
- 已用 PostgreSQL 和模拟 Expo 响应检查账号隔离、重复投递、状态过时、回执和错误日志。Android 和 iPad 模拟器验证未配置项目时的提示。真实送达和点击通知仍需项目签名与真机。

### Phase 1.6.3 · 手机系统分享和后台提交

- Android 分享入口和 iOS 分享扩展在手机上保存链接后返回来源应用。多链接先勾选，后台提交不启动阅读界面。iOS 钥匙串和 Android Keystore 保护登录信息，队列按服务器和账号隔离。
- 任务页展示本机待发、失败和重复记录。可重试、查看原文档、确认覆盖或单独移除记录。未收到任务确认时不会当成已完成。
- 使用合成网页和隔离数据库在两个模拟器验证系统分享。Android 另测断网恢复、服务端不可达后手动重试和快速取消勾选，iPad 另测主应用关闭时分享、查看重复收藏和确认覆盖。真机签名、推送和公开站点仍待验证。

### Phase 1.6.2 · 手机登录、应用内剪藏和阅读整理

- 新增 Expo 开发客户端 `apps/mobile`。登录令牌放在系统安全存储。支持粘贴多链接、剔除推广链接、重复收藏查看或确认重抓、按页查看进度及失败原因。可搜索资料库、移动三层目录、改标签、删除和恢复。手机不编辑正文。
- WebView 按 Markdown 顺序显示表格、代码、数学公式、Live Photo 和视频卡片。附件使用短时签名地址，未上云或加载失败时显示提示。网页原有 HTML 作为文字显示，外部图片不会自行发起请求。
- Android arm64 调试包和 iPad 模拟器 Debug、Release 已编译。iPad 模拟器连接隔离的服务端、PostgreSQL 和 Chromium，使用合成网页验证注册、提交、读取正文、整理、恢复、重启、深色主题、多链接筛选及重复收藏查看原文档。未覆盖真机、系统分享、推送和公开站点。

### Phase 1.6.1 · 共享多链接识别

- 手机和桌面可通过 `@clipopo/shared` 从分享文字中按顺序提取链接、去重并限制数量。桌面剪藏弹窗已改用共享函数，任务标题的截短与显示仍由桌面负责。

### Phase 1.5.4 · 登录工作区、旧数据保护与桌面设置清理

- 打开桌面可登录、注册或选择已有账号。未登录时可以备份未归属的旧记录，校验文件并再次确认后才能清空。旧数据不会随登录自动上传。会话失效时，未保存草稿仅供原服务器与账号恢复。
- SQLite V6 保留旧文档归属和只读状态，删除同步策略、供应商配置及对应的界面和 IPC。镜像设置提醒多台电脑避免共用同一网盘文件夹。
- 删除内置密钥、桌面直连模型和语音服务的实现。保留采集预设、下载限制、代理、工具链检测和本机文件导入。独立视频笔记使用已有字幕和可用的预览帧。文章内视频只按媒体 ID 归档。

### Phase 1.5.3 · 桌面网页进入服务端任务队列

- 桌面网页剪藏和重抓交给 CloudRunner 采集、服务端清洗。桌面按账号查询任务并在完成后同步文档，失败时显示具体阶段和原因。已删除本地清洗、清洗包依赖和相应的 ESLint 例外。
- 已收藏链接支持打开原文、重抓覆盖和另存新篇。批量提交可以逐条处理重复链接，仅重试失败条目。原文在重抓期间移入回收站时，任务失败并保留删除状态。
- 每台在线且未失败的电脑均有顺位保护时间。云端进程中断后，其他云端进程可以续接已验证的进度。桌面保留补抓缺图、内置浏览器、本机视频导入及媒体工具。

### Phase 1.5.2 · 桌面联机保存、目录与回收站

- 新建、编辑、导入、归档、删除和恢复先由服务端确认。桌面按账号拉取最新内容，再更新 SQLite V5、搜索索引和 Markdown 镜像。断网时仍能阅读缓存和本机视频。
- 两台设备同时改正文时，用户可以查看云端内容，再选覆盖或另存为新笔记。覆盖前保存一版可回退的正文。如果确认期间又有人保存，需要重新确认。取消自动创建冲突副本和后台推送旧记录。
- 侧边栏可按最多三层目录筛选、移入新文件夹或移回根目录。回收站显示剩余天数，30 天内可恢复。目录、标签和媒体分别提交，避免改写正文。
- 超过 25 MiB 的视频只在下载过的电脑保留本地文件引用，其他设备接收原链接和符合大小限制的封面。Markdown 导入只接受随文件提供的本地附件。清理旧版记录前再次核对账号、导出文件和文档版本。

### 目标与背景

- 修复架构评审识别的第一批同步协议与服务端稳定性 Bug，并剥离领域层与数据层中的硬编码 UI 文案。
- 完成上线前 SQLite/PostgreSQL 基线迁移收口与单台云服务器（Docker Compose + Nginx HTTPS + 同机 Postgres 18 / 本地 Blob 卷）生产部署基础设施。

### 关键变更

- **Phase 1.5.1 桌面端标准 Markdown 导入导出（超 3 层目录归并）、多级 `folderPath` 镜像与旧本地数据「先导出再清空」安全阀（`packages/core` · `apps/desktop`）**。新增桌面 SQLite V4 `folder_path` 迁移并透传至同步推送；升级 `MdMirrorService` 按最多 3 层 `folderPath` 组织物理子目录，移动目录时保持相对 `assets/` 有效并自动清理空父目录；新增标准可往返 Markdown 导出（标准 YAML Frontmatter + 相对附件 + 落盘校验）、Markdown 文件夹/单文件导入（兼容本应用导出、Obsidian 双链图片与 Notion 相对图片，超过 3 层的子目录全部自动迁移归入第 3 层，并拦截越界路径遍历）以及旧版本地数据（未归属账号、`local_only`、冲突副本与待撤云）先导出校验再二次确认清空的保护流程。

- **Phase 1.4 云端 Playwright 抓取进程、服务端租约级资源上传与容器隔离栈（`packages/capture-engine` · `apps/server` · `apps/cloud-runner`）**。将纯浏览器宿主无关的 SPA 就绪、预算化懒滚动、网络追踪与 URL 安全判定提升至 `@clipopo/capture-engine` 供桌面与云端共享；在服务端补齐 `/v1/runner/jobs/site-specs` 与活跃租约校验的 `/v1/runner/jobs/:jobId/blobs/{check,:hash}` 接口；新增独立进程 `apps/cloud-runner`（Playwright Chromium 每任务隔离上下文、DNS 级 SSRF 与内网单标签域名拦截、按站点直连/住宅代理出口与缺配快速失败、租约自动续租、受限页转入 `waiting_human` 保留标题与来源、基于已验证 `media_manifest` 检查点免重抓续跑、完成即删临时文件与失败短 TTL 清理）；新增 `Dockerfile.cloud-runner` 并在 `docker-compose.prod.yml` 通过 `db_net` / `app_net` 隔离数据库与抓取容器，补齐真实无头 Chromium、PostgreSQL 及工程边界测试。

- **Phase 1.3 服务端多主机顺位队列、唯一清洗入库与云端权威同步闭环（`packages/shared` · `apps/server`）**。新增 PostgreSQL `0003_multi_device_clip_jobs_and_folders.sql` 迁移（扩展 `devices` 顺位/接单开关与 `documents` 目录/1 版回退快照，新增 `clip_jobs`、`clip_job_checkpoints` 与 `site_egress_policies`）；落地 `/v1/devices` 设备管理、心跳、顺位重排与移除即刻吊销鉴权并释放活跃租约；落地 `/v1/clip-jobs` 与 `/v1/runner/jobs` 双通道调度（主力 `#1` → 备用 `#2` `15s` 保护窗、离线/失败跳过、`targetDeviceId` 锁死单机、门禁先顺延后静默 `waiting_human` 接管）、服务端调用 `clipDocument` 清洗及 `<= 25 MiB` 云端资源核验同事务入库；在 `/v1/sync` 补充局部元数据/按 `mediaId` 媒体回填、正文 `baseVersion` 防覆写与 1 版快照回退、软删防复活与 30 天显式恢复；在 `/v1/blobs` 补充短时签发下载地址与四源引用安全孤儿 Blob 回收，并在真实 PostgreSQL 集成测试中全量验证。

- **补完单用户多主机调度与云端权威写入规范（[ADR-0013](./adr/0013-multi-device-scheduling-and-cloud-authoritative-writes.md)）**。统一全仓多设备表名（扩展 `devices`，固定 `clip_jobs`、`clip_job_checkpoints`、`site_egress_policies`）并前置到 Phase 1.3；确定电脑顺位（`#1` 主力 → `#2` 备用）、接单开关、`15s` 防抢单保护窗、失败设备跳过防死循环与 `targetDeviceId` 锁死单机；明确单机执行遇门禁先顺延再静默进入 `waiting_human`（绝不跨机弹窗）、不完整剪藏提醒主力/云端重解析、`25 MiB` 云端与单机缓存分离防跨机 404、元数据/媒体局部 `syncSeq` 更新与正文 `baseVersion` 防静默覆写（配 1 版回退快照）、移除设备即刻吊销鉴权并释放租约，以及 Markdown 镜像单机本地隔离；同步更新 [spec.md](./spec.md)、[四阶段路线图](./proposals/cloud-agent-mobile-roadmap.md)、[迁移方案](./proposals/code-structure-migration.md) 与目标流程图。

- **Phase 1.2 媒体保护和按需转写**。对站点和通用提取路径，在 Defuddle 前保护视频、播放器和 Live Photo，清洗后按正文顺序编号并通过 `diagnostics.mediaReconciliation` 报告缺失项。桌面端保存可用正文并记录缺失位置。普通文章剪藏、手动归档和重试不再下载字幕、调用 ASR 或向正文追加 AI 笔记，独立视频笔记保留原有生成流程。详见[实施方案](./proposals/code-structure-migration.md)。

- **统一网页清洗职责和工程边界**。[ADR-0012](./adr/0012-server-cleaning-and-workspace-boundaries.md) 确定新任务由 Runner 抓取、Server 清洗和提交。同步更新工程规则、[产品规范](./spec.md)、[迁移方案](./proposals/code-structure-migration.md)和流程图，单列旧版桌面退出条件。将 Markdown 图片链接替换移至共享包，桌面端仅保留 `article-reparse.ts` 的旧版清洗入口。ESLint 按宿主限定依赖，并将越界导入测试纳入 `pnpm check`。

- **Phase 1.1 共享契约与[文件级迁移方案](./proposals/code-structure-migration.md)**。为文档推送和拉取增加最多三层的 `folderPath`，复用服务端 `syncSeq` 比较写入顺序，按 `deletedAt` 计算 30 天回收期限。新增[剪藏任务、租约和按媒体区分的检查点](./flows/cloud-clip-job.mmd)，补充[同步目标流程](./flows/document-sync-lww.mmd)。服务端队列、数据库迁移和桌面转写行为留到后续步骤接入。

- **重写顶层架构决策与四阶段演进路线图（[ADR-0011](./adr/0011-cloud-control-plane-dual-runner-agent-and-mobile.md) · [云控双端/双 Runner/智能体总纲](./proposals/cloud-agent-mobile-roadmap.md)，取代 [ADR-0010](./adr/0010-multimodal-agent-runtime-and-knowledge-workspace.md)）**：基于 95 题产品决策记录与架构访谈，确立「服务端统一控制面（去仅本地模式与 BYOK、LWW 同步、30 天回收站、最多 3 层 `folderPath` + 标签）+ 桌面/云端双 Runner 租约与检查点跨机接力 + 平台托管 Flash/Pro 多模态网关与积分结算 + `clip-engine` 清洗前视频锚点保护与对账 + 共享 `packages/agent-core` 正交工具原语与 `ActionProposal` 安全写库 + React Native (Expo) 手机端系统分享与 WebView 阅读」完整 4 阶段蓝图（本次仅更新架构文档，未改动业务代码）。

- **调整「视频与采集」默认配置并优化 YouTube 解析错误透传与 Cookie 导出（`packages/shared` · `apps/desktop` · `docs`）**：
  - 将 `VideoClipSettingsSchema` 默认采集预设由 `lightweight` 调整为 `full_archive`（完整归档），`DEFAULT_VIDEO_SAFETY_VALVES.qualityCap` 默认画质上限由 `1080p` 调整为 `720p`（保留 `500 MB` / `30 分钟` / `3 个` 与空代理默认值）；同步更新 `VideoSettingsSection.tsx` 预设角标、画质选项与代理占位示例（`http://127.0.0.1:8080`），以及 `spec.md`、`ADR-0007`、`video-note-local-runner.mmd`。
  - 在 `resolveVideoSourceWithFallback` 中记录主解析器失败日志与 `onTrace`（`<resolver>_error`），并针对 `youtube` 移除无效的 L2 浏览器流嗅探兜底，避免吞掉 `yt-dlp` 真实报错并写入空壳 `"- YouTube"` 卡片；更新 `formatYtDlpError` 为合规、中性的站点访问受限与登录提示并统一现用菜单名「设置 → 浏览器与站点登录」；清理 `proxy-load.ts` 非中性注释。
  - 升级 `exportClipSessionNetscapeCookies` 按目标站点同源主域族筛选未过期 Cookie（`youtube.com` / `youtu.be` / `youtube-nocookie.com` 导出 `youtube.com` 与 `google.com`；`b23.tv` 兼容导出 `bilibili.com`），补齐 `clip-cookies.test.ts` 与相关主进程/渲染进程单测。

- **新增多模态桌面智能体运行时与个人知识工作台架构设计（[ADR-0010](./adr/0010-multimodal-agent-runtime-and-knowledge-workspace.md) · [三阶段实施路线图](./proposals/multimodal-agent-roadmap.md)）**：明确采用 `Vercel AI SDK` 在 `apps/desktop/src/main/agent/` 构建隔离于 `@clipopo/core` 的单一多模态主模型智能体底座，完整规划「Stage 1：`CapturePageSession` 会话式抓取、0 Token 快筛 + 多模态图文/视频无损分流与云端版本绑定本地规则自进化 → Stage 2：`folderPath` 多级文件夹同步/镜像、自动归档与原稿快照保护整理 → Stage 3：SQLite 标题感知分块 FTS5 Agentic 检索与右侧栏并排全库个性化问答」三阶段实施蓝图（本次仅落盘架构设计与路线图文档，未改动业务代码）。

- **桌面端内测版 v0.1.5** 将应用版本从 0.1.4 升至 0.1.5，面向 Apple 芯片 Mac、Intel Mac 和 Windows x64 分发，包含顶栏下载/校验/解压圆环进度、应用内同盘预暂存安装准备进度与瞬切重启。
  - 三个平台的 ZIP、Ed25519 签名与清单已上传至腾讯云 COS（`webclip-1381111088` / `ap-shanghai`），回拉校验 `latest.json` 与 `latest.json.sig` 与本地逐字节一致；Apple 芯片 Mac 原生完成工具与编码探测，Intel Mac 和 Windows x64 为交叉构建及校验。

- **桌面端自动更新进度环与应用内同盘预暂存准备进度**：
  - 扩展桌面端 `AppUpdateStatusDto`（`apps/desktop/src/shared/updater-ipc-schemas.ts`），新增 `verifying`/`extracting` 阶段与 `progress`/`transferredBytes`/`totalBytes`/`installStage` 字段（不动 `packages/shared`）。
  - 新增纯 SVG 复用原语 `ProgressRing`（响应 `prefers-reduced-motion` / `data-reduce-motion` 与深浅语义变量）与 `HeaderUpdateControl`：顶栏右侧在下载/校验/解压阶段展示中性轻量圆环进度（悬停与读屏提供完整百分比与 MB 信息），就绪后切换为蓝色「更新 vX.Y.Z」按钮；点击更新后在应用内先执行同盘预暂存拷贝（`preStageUpdateBesideInstallTarget`）并原位显示 `准备安装 · X%` → `正在重启...`，拷贝失败自动回退 `ready` 态，完成后由后台脚本执行毫秒级同盘改名与重启（保留跨盘/句柄占用 `robocopy /MIR` 兜底）。
  - 拆分 `update-archive-utils.ts` 与 `update-service-helpers.ts` 保持模块精简；同步更新 `visual-spec.md`、`ui-implementation.md`、`ui-roadmap.md` 并补齐单测。

- **桌面端内测版 v0.1.4** 将应用版本从 0.1.3 升至 0.1.4，面向 Apple 芯片 Mac、Intel Mac 和 Windows x64 分发，用于端到端实机验证自动更新（`v0.1.3 → v0.1.4`）。
  - 三个平台的 ZIP、Ed25519 签名与清单已上传至腾讯云 COS（`webclip-1381111088` / `ap-shanghai`），回拉校验 `latest.json` 与 `latest.json.sig` 与本地逐字节一致；Apple 芯片 Mac 原生完成工具与编码探测，Intel Mac 和 Windows x64 为交叉构建及校验。

- **桌面端内测版 v0.1.3** 将应用版本从 0.1.2 升至 0.1.3，面向 Apple 芯片 Mac、Intel Mac 和 Windows x64 分发，包含自动更新 P0/P1 修复（Windows 跨盘替换、无黑框、真实权限探测、系统代理与断流续传、失败退避重试）。
  - 三个平台的 ZIP、Ed25519 签名与清单已上传至腾讯云 COS（`webclip-1381111088` / `ap-shanghai`），回拉校验 `latest.json` 与 `latest.json.sig` 与本地逐字节一致；Apple 芯片 Mac 原生完成工具与编码探测，Intel Mac 和 Windows x64 为交叉构建及校验，Windows 热替换脚本仍待实机验证。

- **修复桌面端自动更新 P0/P1 问题（Windows 跨盘替换、无黑框、真实权限探测、代理与断流续传、失败退避重试）**：
  - Windows 热替换脚本（`update-installer-scripts.ts` / `update-installer.ts`）改为 UTF-8 BOM PowerShell + JSON 参数文件并由纯 ASCII `wscript.exe` VBS 无窗口启动（消除 Windows 11 黑框与中文路径编码坑）；用 `Get-Process` 精准等待主进程及同安装目录子进程退出；优先 `robocopy /E` 暂存同盘符后原子替换，遇目录句柄占用自动回退 `robocopy /MIR` 原地同步，并记录 `updates/apply-update.log`。
  - macOS 热替换增加 `/AppTranslocation/` 只读路径拦截、同卷 `ditto` 预暂存与日志；双端 `isInstallTargetWritable` 改为真实临时文件写入探测（修复 Windows `fs.access(W_OK)` 假阳性）。
  - 下载与解压（`update-downloader.ts` / `updater-subsystem.ts` / `update-service.ts`）接入 `electron.net.fetch` 继承系统代理；Windows 解压优先调用 `%SystemRoot%\System32\tar.exe`（`windowsHide: true`）并回退 `Expand-Archive`；下载中途断流/5xx/403 支持带退避的 `Range` 自动续传重试；检查失败新增 `5m / 15m` 短退避重试。

- **桌面端内测版 v0.1.2** 将应用版本从 0.1.1 升至 0.1.2，面向 Apple 芯片 Mac、Intel Mac 和 Windows x64 分发，包含新版文档信息面板与拖拽交互。
  - 三个平台的 ZIP、更新签名和清单已发布至腾讯云 COS。远端大小与 CRC64 校验一致，三个目标的更新接口均返回 0.1.2，签名和分段下载验证通过。
  - Apple 芯片 Mac 在受限命令行环境中无法完成工具与启动探测，改用解压后的应用实测启动。文档列表、账号列表和设置均加载成功，四项内置工具均已就绪。Intel Mac 和 Windows x64 仅交叉构建及校验。

- **桌面端文档信息面板**
  - 右侧面板与正文画布上下对齐，拖动两者间的空隙即可调宽，双击居中的短手柄恢复默认宽度。拖动上限随可用空间调整，避免拖动时遮住正文。
  - 目录和文档信息默认展开，短文省略空目录。存储、附件与采集记录使用 Radix 折叠分组，支持键盘导航。来源和附件支持复制完整地址，采集记录优先显示结果和原因，详细步骤按需展开。

- **修复 `/v1/releases/latest` 免登录接口被 `clip` 路由通配鉴权误拦截**：移除 `apps/server/src/routes/clip.ts` 中的 `router.use('*', deps.authMiddleware)`，改为仅挂载在 `/clean` 与 `/clip/site-specs` 两个路由上（保留 `/clean` 的鉴权先于请求体限制顺序），并在 `apps/server/src/routes/releases.test.ts` 新增走完整 `createServerApp` 的免登录回归测试（同时确认 `/v1/clean` 与 `/v1/clip/site-specs` 未带 Token 仍返回 `401`）。

- **桌面端发布上传脚本（腾讯云官方 `coscli`）与 `v0.1.1` 升版**：新增 `apps/desktop/scripts/release-upload.mjs`（根目录脚本 `pnpm release:manifest` 与 `pnpm release:upload`），支持一键下载官方 `coscli` 至 `~/.clipopo/bin/coscli`、调用 `release-manifest.mjs --generate` 签名、使用 `ed25519.ts` 内置公钥与 SHA-256/字节大小做上传前校验，支持 `~/.cos.yaml` 或环境变量临时 `.cos.yaml` 鉴权（默认启用 `disableencryption`/`disableautofetchbuckettype` 并传 `--bucket-type COS` 兼容最小权限 CAM 子账号）及 `--dry-run` 演练，并按「先 zip 包、后 `latest.json.sig`、最后 `latest.json`（`Cache-Control:no-cache`）」顺序上传；`apps/desktop` 升版至 `0.1.1` 并更新 [desktop-packaging.md](./desktop-packaging.md)。

- **纯通用 SPA 流量/DOM 静默采集闭环、预算化自适应懒滚动与阶段进度对齐（`packages/site-specs` · `packages/capture-engine` · `apps/desktop`）**：
  - **修复 SPA 首屏 1ms 假阳性抢跑空壳**：重构 `packages/capture-engine/src/probe.ts`（拆出 `dismiss-modals.ts`）以真实可见正文/可见媒体/骨架屏启发式替代裸 `doc.body.textContent` 80 字门槛（不再被 `<script>`/`<style>`/`<noscript>`/`<svg>` 骗过门禁），并将通用登录路径（含 `/i/flow/login`、`/auth/login`、`/account/login`）接入通用门禁检测。
  - **新增纯 DOM 静默传感器与预算化三阶段闭环**：在 `packages/capture-engine` 新增 `dom-quiescence.ts`（`MutationObserver` + `longtask` 传感器、可见内容与骨架屏指标、1 次轻扰动）并升级 `lazy-scroll.ts`（支持内部 `overflow-y: auto/scroll` 滚动容器自动识别与虚拟列表顶部锚点卸载检测）；在 `apps/desktop/src/main/clip` 拆出 `clip-web-request.ts` 会话多路生命周期分发器，新增 `network-activity-tracker.ts`（按 `webContentsId` 追踪 `mainFrame`/`subFrame`/`script`/`stylesheet`/`xhr` 在途请求，自动豁免 WebSocket、SSE `text/event-stream`、音视频/图片/字体、埋点与 `204` POST 及 `>4s` 挂起长轮询），并在 `spa-readiness.ts` 与 `traffic-aware-scroll.ts` 落地两段式快站保护（SSR/显式规格 `180ms` 微确认免 500ms 慢站税）、`450ms` 双信号静默窗、`20s` 全局硬预算、全步骤退出原因元数据落盘及采集层/快照层双空壳熔断（不再把 521 字节空壳发给云端换回误导的 `NO_RULE`）。
  - **修正任务失败阶段红框错位**：`ClipService` 在调用 `cleanArticleWithPolicy` 期间保持 `extracting`（提取正文）阶段，仅在清洗成功后切入 `archiving`（归档媒体），使正文提取失败时任务视图准确标红「提取正文」。
  - **补齐测试与 8 类原型金标基准集**：新增 `dom-quiescence.test.ts`（含 `node:vm` 序列化脚本隔离测试）、`network-activity-tracker.test.ts`、`spa-readiness.test.ts`（覆盖 SSR 快站、显式规格、X 式 CSR 空壳、骨架屏、WS 推流、SSE/埋点噪音、内嵌虚拟列表、死链空壳 8 类原型）以及 `clip.test.ts` 与 `clip-service.test.ts` 回归用例。

- **桌面端双主题、侧栏与浮层交互**
  - 渲染层图标迁移到 Phosphor React。左右栏开关以图形填充表示展开，焦点与方案选择分开。简化文档属性、任务详情与编辑工具行，统一滚动条、表单、菜单和设置分页尺寸。
  - 侧栏更多操作和右键菜单复用 Radix。更多菜单优先向右展开，移出按钮仍可操作，删除保留确认。文档与任务共用悬停及键盘预览，直接显示列表元信息和任务阶段，取消预览正文请求。
  - 搜索结果保持两行间距，保留全文检索和键盘选择。编辑器斜杠菜单在窗口底部向上展开，方向键选择的项目保持可见。补充菜单定位、焦点、任务状态和来源链接回归测试，更新视觉规范与交接指导。

- **桌面端内置默认百炼 BYOK 配置与 DashScope HTTP 403 预检修复（`apps/desktop`）**：
  - 新增 `bailian-defaults.ts`，为百炼工作空间的语音转写（`/api/v1` + `paraformer-v2`）与大语言模型（`/compatible-mode/v1` + `kimi-k3.1-pro`）提供开箱即用的内置默认 BYOK 配置，严格按默认端点隔离（改用其他服务地址时不泄露内置密钥），支持用户自定义密钥覆盖、显式清除与一键「恢复默认」，并自动自愈本机旧库中误混填的百炼 LLM/ASR 密钥与旧版未配密钥记录。
  - 修复 `DashScopeAsrAdapter.testConnection` 仅探测 `/uploads?action=getPolicy` 导致的模型权限 403 假阳性：补充零费用 `/services/audio/asr/transcription` 权限预检，`mapHttpError` 对 `API-Key restrictions` 给出明确中文提示，并将静音音频的 `SUCCESS_WITH_NO_VALID_FRAGMENT` 转为可读提示。
- **桌面端「已落库文档重新解析」完整体验闭环（`apps/desktop`）**：
  - **分层重新解析后端**：扩展本地存储 `UpdateLocalDocumentPatch`（零表结构变更、零 `packages/shared` 改动）支持原地刷新 `sourceUrl` / `author` / `publishedAt` / `clipRule` 并保留 `id`、`createdAt` 与既有标签；网页剪藏新增 `CLIP_REPARSE_DOC` 通道与「重新采集网页（`full`） / 仅补抓缺失图片（`repair_media`，基于最新正文替换 `blob://` 不丢手写文字）」两档队列任务；视频笔记扩展 `VIDEO_REGENERATE_NOTE` 为「仅重新生成 AI 笔记（`summary_only`） / 完整重新解析视频（`full_reparse`，清理旧字幕缓存并重跑完整 L1/L2 源解析与本地 CAS 重提）」两档，均支持「覆盖当前文档 / 另存为新副本」与并发正文编辑防覆盖保护（仅增删标签不再误中断）。
  - **克制常态入口与降级主动修复**：移除视频笔记标题下常驻的「重新生成并另存为副本」行以保持阅读骨架纯净；在顶栏「更多操作」、侧栏条目菜单（不切换当前阅读文档）与右栏信息面板统一提供「重新解析...」；新增统一 `ReparseModal`（按 `localRev` 与降级态智能默认覆盖或另存副本，已编辑文档切覆盖时主动提示，并附内置浏览器打开来源页快捷入口）及 `DocumentReparseBanner`（仅在后台重解析进行中、缺图、正文降级或视频无字幕占位态时展示进度/一键补抓/重新解析）；`ClipTaskView` 与 `VideoJobView` 补齐「返回原文档」与失败态「内置浏览器登录/验证」；`useTargetDiagnosticTrace` 按文档 `updatedAt` 自动刷新最新诊断记录。
- **桌面端应用图标与品牌资源接入**：将浅/深色应用图标与品牌 SVG 归档至 `apps/desktop/resources/icons/`；`scripts/package.mjs` 接入 macOS `.icns` / Windows `.ico` 与运行时 PNG 图标资源，主进程补齐 Windows/Linux 窗口图标与 macOS 开发态 Dock 图标，渲染入口新增随系统配色切换的 SVG favicon。
- **桌面端 Phase 8（工作区交互修复）**。镜像设置保存失败会保留目录草稿，编辑保存失败时前进和后退位置不变。侧栏在同步失败时提供重试，快速搜索立即按本次输入匹配本地结果，返回文档时恢复阅读位置。侧栏按需预览其他文档，迷你目录可查看章节摘要并用键盘定位。窄窗口将前进、搜索收进更多菜单。新增失败后重试、搜索、导航、阅读位置和预览交互回归测试。
- **桌面端视觉改造 Phase 7（微交互、快捷键、内置浏览器顶栏与防回退收口）**：内置浏览器标签关闭按钮改为悬停/聚焦/活动标签显现并补全无障碍标签与输入法保护；补齐全局后退（`⌘[`/`Alt+←`）、前进（`⌘]`/`Alt+→`）与设置（`⌘,`/`Ctrl+,`）快捷键；从 `tokens.css` 删除废弃别名 `--bg`/`--border`/`--surface-hover`，并在 `renderer-styles.test.ts` 新增防回退扫描测试（禁止废弃别名与 `backdrop-filter`）。
- **桌面端视觉改造 Phase 6（任务视图、侧栏任务行与媒体状态）**：新增 `TaskView.module.css` 与 `SidebarVideoJobs.module.css`，统一 `ClipTaskView`、`VideoJobView` 与 `SidebarVideoJobs` 为语义反馈色对与 `components/ui` 原语；清除 `MarkdownImage` 内联样式并区分 `needs_confirm` / `failed` 媒体徽章配色。
- **桌面端视觉改造 Phase 5（设置窗口与 7 个分区收口）**：`SettingsPage` 重构为三分组导航（偏好设置 / 采集与存储 / 系统）+ 底部账号入口、胶囊搜索框、窄屏两层切换与未保存草稿保护弹窗（保存更改 / 放弃更改 / 继续编辑）；新增 `SettingsShared.module.css`（`@container < 480px` 单列降级）并统一迁移账号、记忆账号列表、镜像与诊断、浏览器与 Cookie、视频采集、AI 与转写、工具链全部子模块至 `components/ui` 原语，清除内联样式与废弃变量。
- **桌面端视觉改造 Phase 4（阅读器、编辑器、属性与迷你目录）**：读写共享固定骨架（可换行标题 → 轻量元信息行 → 正文），完整来源/版本/镜像/折叠附件清单与采集记录迁入 `RightOutlinePanel`；新增 `useReadingContinuity` 实现滚动位置与视频进度记忆（不自动播放）、切模/源码/宽屏/主题锚点恢复与章节高亮；重构 `MiniToc`（单一键盘停靠点、当前章节加长线、可滚动浮层）；代码块复制 1.2s 对勾与读屏播报、Mermaid 重绘保原图、编辑器工具栏保存失败持续提示与重试，以及气泡菜单无障碍补齐。
- **桌面端视觉改造 Phase 3（Electron 窗口、顶栏、侧边栏与工作区）**：macOS 启用 `hiddenInset` 一体化融合标题栏与 `nativeTheme` 启动底色；重构 44px 单顶栏（折叠/前进/后退/搜索簇对齐侧栏、移除正常态重复同步徽章）；新增 `⌘K` / `Ctrl+K` 全局搜索弹窗、左右栏拖拽调宽与本机持久化、窄屏正文 `< 560px` 响应式降级；侧边栏重组为全宽采集入口、4 类计数导航、活跃任务置顶、按「今天 / 昨天 / 过去 7 天 / 更早」分组、固定 `56px` 尾区悬停原位操作、400ms 文档预览与右键菜单，以及极简同步底栏（异常主动条 + `hoverPreview` 外观开关）。
- 新增桌面端前端治理与多 AI 交接文档（[ui-roadmap.md](./ui-roadmap.md)、[ui-anti-patterns.md](./ui-anti-patterns.md)、[ui-implementation.md](./ui-implementation.md)），并纳入 `AGENTS.md` 桌面端 UI 必读约束；记录 Phase 1–2（`ea3ef47`）已完成状态与后续 Phase 3–7 任务清单。
- 桌面端统一按钮、图标按钮、输入框、多行输入、分段控件、开关、提示、菜单、浮层与模态窗口。顶栏菜单支持键盘导航，删除前确认。侧栏可单独筛选视频笔记，文档计数与筛选结果一致。设置和采集共用弹窗与焦点管理。
- 链接剪藏按网页和视频分组提交。某组失败时保留该组链接，重试时跳过已成功的组。新建笔记前检查当前编辑内容是否保存成功。开发模式增加[双主题组件预览](./visual-spec.md#组件预览)。
- 将[全局视觉规范](./visual-spec.md)列入项目工程约束。桌面端将颜色、排版、间距、圆角、阴影与动效集中到基础样式，新增明暗色表与对比度回归测试。
- 桌面端新增「设置 → 外观」。浅色、深色与跟随系统可切换，界面密度、字号、行高、宽屏、迷你目录和减少动态效果可在本机记忆。主窗口与内置浏览器工具栏共用主题，网页和媒体保持自身配色。设置窗口支持键盘操作和 Esc 关闭。
- 新增 [桌面端全局视觉规范](./visual-spec.md) 和浅色、深色对照样张，定义跟随系统、配色、排版、间距、组件状态、阅读与编辑连续性及验收条件。本次仅更新设计文档。
- 新增桌面端静默自动更新体系（[ADR-0009](./adr/0009-desktop-self-update-ed25519-cos.md)）：`packages/shared` 新增版本清单契约（`release.ts`）；`apps/server` 新增免登录 `GET /v1/releases/latest` 路由与私有腾讯云 COS SigV4 GET 预签名存储（`s3-presign.ts`、`cos-release-store.ts`，零私钥/零客户端 COS 凭证）；`apps/desktop` 升版至 `0.1.0`，新增离线 Ed25519 签名脚本 `scripts/release-manifest.mjs` 与后台静默下载/双重校验/预解压/脱离式热替换回滚引擎（`src/main/updater/`），仅在更新就绪后于顶部栏右侧显示醒目「更新 vX.Y.Z」胶囊按钮。
- 桌面端 BYOK 预填百炼工作空间的 kimi-k3.1-pro 摘要与 Paraformer 中文转写配置。两项服务分别保存密钥，已有配置继续生效。系统加密不可用时拒绝保存新密钥，测试和保存新地址时不会沿用其他地址的密钥。
- 修复首次上传中删除笔记后条目重新出现的问题。创建回执丢失时，拉取到云端首版也能补发删除。上传前就已删除的草稿仍留在本地。
- 推送冲突和普通拉取共用一个写入入口。附件下载完成后，SQLite 在同一事务内保留最新本地修订并写入云端版本，写入失败时整体回滚。
- Markdown 镜像导出失败会记录警告，已保存的文档仍能推进同步进度。切换账号后，旧任务仍会停止。
- 桌面端列出已保存账号时只读取元数据，使用快捷登录时才解密对应密码，避免启动时因账号列表触发系统钥匙串访问。
- 修复同步、剪藏、视频队列和诊断上传在切换账号时可能沿用旧任务的问题。旧版没有账号标识的队列不自动执行，保留原始记录。
- 修复源码自动保存后切换编辑视图可能回写旧正文的问题。编辑器保留引用式链接、图片和定义原文。视频重新生成另存副本，失败或原文已更改时保留原笔记。
- 本地写入后统一触发同步和 Markdown 镜像。镜像按完整文档记录维护文件，仅清理可核实归属且未改动的副本，停止按目录名后缀递归删除。
- 收起默认和单条同步策略选择，保留旧策略、同步状态、云端清洗与本地 Markdown 镜像。
- 新增 [桌面端开发和内测打包](./desktop-packaging.md)，为 macOS arm64、macOS x64、Windows x64 准备 FFmpeg、FFprobe、yt-dlp 和 Deno，支持版本检测、内容校验、媒体探测、按需构建 ZIP 和解压启动验证。

- **双档站点 UA 策略与重定向代理防误降级（`packages/shared` · `packages/site-specs` · `apps/desktop`）**：
  - `@clipopo/shared` 新增 `CaptureUaModeSchema`（`'chrome' | 'native'`）与 `SiteCaptureConfig.uaMode` 可选字段；`@clipopo/site-specs` 新增 `v2ex` 捕获规格（`uaMode: 'native'`）并支持 override 合并。
  - `apps/desktop` 新增 `clip-ua.ts`：启动时清洗 `app.userAgentFallback` 剥离 `@clipopo/desktop/...` 保留原生 Electron UA；默认 `'chrome'` 档剥离 `Electron/...` 并按 UA Reduction 收敛为 `Chrome/<MAJOR>.0.0.0`（修复知乎问答页未登录触发 `/account/unhuman`）；`'native'` 档保留原生 Electron UA 与 `Sec-CH-UA` 自洽；遇到 Cloudflare 人机校验时运行时自动将该主域升档为 `'native'` 并同步到 `ElectronCapturer`、`captureVideoViaBrowser` 与 `BrowserTabService` 多标签内置浏览器，以及修复 `electron-capturer.ts` 门禁级风控 Cookie 清理后立即重采。
  - `proxy-load.ts` 修复将 `ERR_ABORTED (-3)` 页面 JS 重定向误判为代理故障并把共享会话降级为 `direct` 的问题，并补齐 `clip-ua.test.ts` 与 `proxy-load.test.ts` 单测。
- **剪藏自动过人机校验：检测到拦截页自动弹出内置浏览器（`packages/capture-engine` · `apps/desktop`）**：
  - `capture-engine`：挑战检测提升为优先于 contentReady（强特征 `_cf_chlOpt` / `#challenge-form` / CF 中文文案 / 挑战标题整句匹配），并新增纯函数 `detectChallengeSignature`（快照层硬闸签名，覆盖 CF 2025+ 混淆拦截页；普通页面的 JS Detections 脚本与内嵌 Turnstile 刻意不参与判定防误伤）；同步单测。
  - `capture-gates.ts` 新增 `waitForChallengeHumanPass`：剪藏检测到人机校验时**自动在内置浏览器中以新标签打开目标页**（单例 `BrowserTabService`，不打断用户正在看的页面），隐藏采集窗后台定期重载探测，共享分区的 `cf_clearance` 生效即自动继续剪藏；180s/次、超时/取消才报可重试错误。门禁期与快照硬闸统一走该流程。
  - `electron-capturer.ts` 采集循环加**快照层硬闸**：门禁通过后的 DOM 快照再做签名复检（防 CF 在懒滚动提取期间二次弹验证），首次命中静默清理该域 CF 风控 Cookie（`clip-cookies.ts` 新增 `clearClipSessionRiskCookies`，不动登录态）并自动重采；仍命中弹浏览器等人工（最多 3 次），任何路径下验证页都不可能成为文档。恢复动作提取至 `challenge-recovery.ts`。
  - Cookie 导出函数从 `clip-session.ts` 迁移至 `clip-cookies.ts`（ESLint 350 行约束），导入方同步更新；采集链路其余行为不变。
  - 独立子代理代码审查后修复（见 `docs/reviews/2026-12-24-ekko-browser-port.md`）：标签视图显式 add/remove 生命周期（消除僵尸子视图与遮挡白屏）；验证标签按 URL 去重 + 容器窗 restore/show/focus 置前；门禁级与快照级挑战恢复统一为单一闭包（等待计数共享、上限 3 次语义真实生效）；`waitForChallengeHumanPass` 透传采集 specs、处理 soft_modal、URL 截断移除（openTab 失败快速报错）；popup→新标签的 handler 覆盖改为有意行为并补 deny 日志；通道常量单点化（shared/browser-tabs-ipc.ts，preload 不再字面量双写）；删除 onState 死代码；空标签分支标题双后缀修复；`resolveDesktopChromeUserAgent` 更名 `resolveClipClientUserAgent`；`loadWithProxyFallback` 迁出至 `proxy-load.ts`。
- **内置浏览器移植：ekko-studio 式多标签浏览器（`apps/desktop`）**：
  - 参考开源项目 ekko-studio 的内置浏览器实现（`WebContentsView` 多标签 + 真实持久会话 + 环境零伪装），在独立容器窗口中落地 Clipopo 版多标签内置浏览器；裁剪其 Profile 多开/CDP 自动化/批注/Broker，保留核心体验：真实可见标签页（人机校验可正常交互）、`persist:webclip` 会话与剪藏采集共享登录态及 `cf_clearance`、下载走系统保存对话框。
  - 新增 `main/browser/`（`browser-tab-service.ts` 标签页生命周期与视图挂载、`browser-url.ts` SSRF 导航白名单、`browser-types.ts`、`browser-window-host.ts` 单例宿主）与 `main/ipc-browser-tabs.ts`；新增 `renderer/browser-chrome/`（零依赖标签条/地址栏 chrome 页，经 contextBridge 受控 IPC）与 `shared/browser-tabs-ipc.ts`（open/state/navigate/activate/close/action 六通道 + zod Schema）；`electron.vite.config.ts` 增加第二 renderer 入口。
  - `clip-session.ts`：UA 策略对齐 ekko——`normalizeClipUserAgent` 仅剥离 Clipopo 自身 app token，保留 Electron 原始 UA（与二进制 Client Hints 自洽，消除"UA 称 Chrome 而 Client Hints 报 Chromium"的机器人矛盾特征）；移除采集/视频/浏览器窗口的逐窗口 `setUserAgent`，统一会话级 UA；新增 `registerClipDownloadPolicy`（内置浏览器标签允许下载，隐藏采集窗口维持取消策略）。
  - `browser-session-manager.ts` 的设置页「打开内置浏览器」入口升级为多标签窗口（保留原单窗口行为作兜底）；采集链路（隐藏捕获窗/门禁/媒体嗅探/图片抓取/Cookie 设置页）行为不变。
- **统一剪藏黑匣子记录与隐私合规云端失败案例收集（`docs/adr/0008` · `packages/shared` · `apps/server` · `apps/desktop` · `scripts`）**：
  - 落地 `ADR-0008` 并更新 `docs/spec.md` 与 `docs/deploy-vps.md`：明确本地 25MB 环形黑匣子、云端 500MB/30天/1000条自动 GC 及 `local_only` / `local_file` 绝不上报的隐私红线。
  - `@clipopo/shared`：扩展 `redact.ts`（`sanitizeDiagnosticUrl` 脱敏查询参数凭证、`sanitizeDiagnosticHtml` 剥离内联大媒体与 `<input>`/`csrf` 敏感值、`extractSafeDomain`），新增 `diagnostics.ts`（统一 `ClipTraceRecord`、`buildDiagnosticFingerprint` 及 `/v1/diagnostics` 上传/查询契约，在 Schema 层硬性禁止 `local_video` 与 `ok`/`canceled` 上报）。
  - `@clipopo/server`：新增 PostgreSQL `clip_failure_reports` 表与正式 Drizzle 迁移 `0002_add_clip_failure_reports.sql`；新增 `PgDiagnosticsRepository`、`createDiagnosticsJanitor`（启动/定时与写后自动淘汰并回收无引用 `_diagnostics/<sha256>.bundle.gz`）、`/v1/diagnostics` 路由（单用户 20 次/小时限流、2.5MB 请求上限、24h 同指纹折叠去重、`DIAGNOSTICS_ADMIN_EMAILS` 管理员拉取鉴权）与 `diagnostics.integration.test.ts`；新增跨平台开发者拉取命令 `pnpm diagnostics:pull`（`scripts/pull-failure-cases.mjs`）。
  - `@clipopo/desktop`：新增 `src/main/diagnostics/`（`ClipTraceRecorder` 对正常剪藏仅存轻量 `trace.json`，对 `failed`/`degraded` 保存 Gzip HTML 与 `<=1280px` 缩放 JPEG 并严格受 25MB / 50条 / 15重包 / 14天 淘汰约束；`DiagnosticUploadService` 遵守 `local_only` 边界与 24h 本地冷却异步上报；`article-trace-builder` / `video-trace-analyzer` 自动识别漏图、空正文、L4 兜底、缺失音轨、无字幕与 AI 总结降级）；升级 `ElectronCapturer` 补齐步骤耗时、重定向轨迹与中途失败隐藏窗口现场抢救；升级 `clip-session` 与 `media-archiver` 采集逐张媒体失败 HTTP 状态码与原因；打通 `ipc-diagnostics.ts` 与前端 `useDiagnostics`，在设置页（上报开关、本地占用与一键清空）、任务失败页及文档右侧面板补齐步骤时间轴与一键打开现场目录入口。
- **视频剪藏稳定性、安全边界、并发一致性与资源治理（`packages/core` · `apps/desktop`）**：
  - **批次 1（止血稳定性）**：新增 `safe-media-fetch.ts` 将 `remote-media-stream.ts` 与 `remote-audio-download.ts` 从整包 `arrayBuffer()` 改为背压流式落盘 + 硬字节上限（2 GiB）；`video-job-queue.ts` 的 `pump()` 增加 `try/catch` 隔离异常，消除幽灵 `running` 与去重键永久锁死；新增 `video-temp-cleanup.ts` 启动清扫 `tmp-video` 并在失败/取消时按前缀清理；`process-runner.ts` 行回调改用 `StringDecoder('utf8')` 修复跨块中文乱码；`ytdlp-service.ts` 改用 `--print-to-file`（消除 2MB stdout 截断与逐行 `existsSync` 风暴）；补全 `remote-video-clipper.ts`、`remote-video-embedded.ts`、`video-note-regenerator.ts` 在异常/取消分支的 CAS Blob 即时回收（拆分 `ytdlp-helpers.ts` 控行数）。
  - **批次 2（统一安全边界）**：`safe-media-fetch.ts` 新增 `fetchSafeExternal`（`isSafeExternalUrl` + `redirect: 'manual'` 逐跳校验 + 跨源剥离 `Cookie`/`Authorization`）并接入视频与音频直链下载；`clean-media-sniffer.ts`、`browser-video-capture.ts`、`ytdlp-service.ts`、`remote-video-clipper.ts`、`remote-video-embedded.ts` 与 `clip-service.ts` 自动回填入口统一校验公网 URL；`yt-dlp` 临时 Cookie 文件加 `mode: 0o600`；`bilibili-subtitles.ts` 限制字幕域名白名单且仅向 `*.bilibili.com` 发送 `Cookie`。
  - **批次 3（数据一致性、安全阀与 DashScope）**：`local-store.ts` 新增 `BEGIN IMMEDIATE` 原子合并 `updateDocumentAtomic`（抽取 `applyDocumentUpdateInDb` 至 `local-store-policy.ts`），`remote-video-embedded.ts`、`video-attach-local.ts` 与 `video-note-regenerator.ts` 均改为写前重读按 `mediaId` 字段级合并，保留即时 `attach`/`release` 响应；下载安全阀落地（`yt-dlp` 传 `--max-filesize`，捕获流超自动阈值降级 `needs_confirm`，`notes_only` 超阀跳过整片下载，`forceArchive: true` 使用硬上限）；`dashscope-asr.ts`（拆分 `dashscope-helpers.ts`）改用 `openAsBlob` 零拷贝流式上传并为全部 5 处 `fetch` 接入 `AbortSignal` 取消。
  - **批次 4（队列持久化、节流、归一化与 GC）**：新增 `video-job-store.ts` 基于既有 `kv_state` 持久化队列（无 schema 升级，重启恢复 `queued` 并将中断的 `running` 降级为 `failed` 防崩溃循环）；`remote-video-runner.ts` 对 `yt-dlp` 进度 IPC 广播做 250ms 节流；`screenshot-markers.ts` 抽帧失败降级为 `[MM:SS](#t=秒)` 链接；新增 `video-key-normalizer.ts` 归一化去重键与五平台缓存键（保留 B 站分 P），`video-transcript-cache.ts` 增加 500 条/90 天 TTL 淘汰；`cas-blob-store.ts` 与 `blob-gc.ts` 自动清扫超时孤立 `.tmp-*` 临时文件。
- **桌面端采集与登录窗口：统一安全边界与反爬探针防护（`apps/desktop`）**：
  - 在 `capturer-security.ts` 新增 `isAllowedCaptureNavigationUrl` 与 `isAllowedClipSubresourceUrl`，新增 `navigation-guard.ts`（`installCaptureNavigationGuard`），统一监听 `will-navigate`、`will-frame-navigate`、`will-redirect` 与 `setWindowOpenHandler`，静默阻止 `bitbrowser://`、`adspower://`、`douyin://`、`xhsdiscover://`、`zhihu://` 等自定义协议在主框架或隐藏 `<iframe>` 中逃逸触发 Windows 系统弹窗（子框架保留 `about:` / `blob:`；登录窗口保留安全 `https:` OAuth 弹窗并递归挂载守卫与沙箱选项）。
  - 加固 `persist:webclip` 会话与各窗口：`clip-session.ts` 统一拒绝所有网页权限请求（通知/剪贴板/摄像头/定位等）并在 `onBeforeRequest` 中取消指向 `localhost`/`127.0.0.1`/私网 IP/`file:` 等子资源与 WebSocket 扫描请求；隐藏采集窗口默认静音（`setAudioMuted(true)`）、放行 `will-prevent-unload` 并取消非代理 HTTP Basic Auth 挂起；主窗口 `index.ts` 补齐 `will-frame-navigate` 与 `will-redirect` 子框架协议拦截。
  - 统一接入 `browser-video-capture.ts`、`electron-capturer.ts` 与 `browser-session-manager.ts`，并补齐 `capturer-security.test.ts` 与 `navigation-guard.test.ts`。
- **视频剪藏：修复独立 `video_note`「离线保存原片」误追加底部折叠块并同步 `assetHashes`（`apps/desktop`）**：
  - 拆出 `remote-video-types.ts` 保持单文件简洁；`remote-video-embedded.ts` 的 `runEmbeddedVideoBackfill` 按 `doc.kind` 分支：`video_note` 仅在占位态（「暂无字幕 / 暂无可用字幕或转写内容」）且拉取到字幕时直接用 `built.contentMd` 整篇替换，已有笔记时仅归档原片不重复拉取或改写正文；`article_clip` 保持底部 `<details>` 幂等追加；归档时同步将视频、封面及关键帧哈希写入 `assetHashes` 并按 `media:<hash>` 写入转写缓存。
- **视频剪藏：抖音 L2 音视频分离配对、回放 `ffprobe` 校验与诊断保留（`apps/desktop`）**：
  - 新增 `remote-media-selector.ts`：回放下载后严格按 `ffprobe` 真值做三态分拣（`muxed` / `video_only` / `audio_only`），绝不将纯音频轨误判为完整 `video/mp4`；画面轨与音频轨按时长差 `<= 3s` 自动配对并调用 `ffmpeg` 合流复验；仅捕获到纯音频流时采用 Option B——拒绝按视频归档，仍用于 ASR 与 AI 总结（放宽 `fallbackVideoUrls` 上限至 6 条并补充 `h1` / `meta[name="description"]` 抖音标题兜底）。
  - 增强 `clean-media-sniffer.ts`：识别 `audio`（优先于 `mp4`/VOD CDN 域名，含 `Content-Type: audio/*`、`mime_type=audio*`）与 `video_only`，支持 HTML `&amp;` 与 ByteDance VOD 无后缀直链反转义提取，并在 `pickBestCleanMedia` 中自动配对 `dashPair` 与输出 `fallbackVideoUrls`。
  - 新增纯函数 `douyin-page-streams.ts`（解析 `#RENDER_DATA` / `window._ROUTER_DATA` 中的 `play_addr` / `bit_rate` / `bit_rate_audio` / `video_model.dynamic_video` Base64 流及标题/封面）；`clip-session.ts` 新增共享 `registerClipResponseHeaderObserver`；`browser-video-capture.ts` 结合响应头升级音频候选、在未见音轨时延迟等待伴生音频流，并优先透传 muxed MP4 / `dashPair`。
  - 拆出 `remote-media-stream.ts`（`ffmpeg -map 0:v:0 -map 1:a:0 -c copy` 失败时自动回退 AAC 转码）；`remote-media-materializer.ts` 回放下载后使用 `ffprobe` 校验 `hasAudio`，纯画面流自动尝试 `dashPair` / `directAudioUrl` 合流或备选直链，仍无音轨则拒绝按完整 MP4 归档并保留诊断；`extractMonoAudio` 失败时透传 `音轨提取失败：...`。
  - `video-transcript-resolver.ts` 透传 `yt-dlp` 音频下载失败原因，`video-note-regenerator.ts` 远端回退无结果时合并去重本地与远端诊断，避免覆盖已有 `hasAudio: false` 提示。
- **视频剪藏 Phase 3 (Wave 3B)：L2 浏览器干净嗅探、抖音/小红书兼容与精简 L4 本地视频关联（`apps/desktop`）**：
  - 新增纯函数过滤器 `clean-media-sniffer.ts`（严格过滤 `.m4s` / `range=` / `v2/range/prot` 等残片与静态资源，仅保留 `.m3u8` / `.mpd` / 完整 `.mp4` 与音频流）及 `clip-session.ts` 共享 `onBeforeRequest` 多路分发器。
  - 新增 `browser-video-capture.ts`（复用 `persist:webclip` 与 `capture-gates.ts` 人机验证/登录墙，支持 B 站 `__playinfo__` DASH 与页面内字幕、静音播放嗅探与 HTML 反转义扫描）和 `remote-media-materializer.ts`（带 Cookie/Referer/UA 回放下载与 `ffmpeg -c copy` 无损合流）。
  - 新增 `resolvers/douyin-resolver.ts`（口令短链提取 + L2 捕获 + L4 元数据卡片兜底），并在 `remote-video-clipper.ts` 为其他平台挂载 `yt-dlp` 失败后的 L2 自动回退。
  - `ElectronCapturer` 同步挂载轻量干净视频嗅探：小红书图文笔记保持不变，视频笔记自动挂入 `mediaManifest` 走后台回填管线。
  - 新增精简 L4「关联本地视频」（`VIDEO_ATTACH_LOCAL_MEDIA`、`video-attach-local.ts` 与 `MarkdownMedia.tsx` 按钮）：仅将本地文件流式入 CAS 并补探测元数据更新 `mediaManifest`，不自动跑 AI 总结或 Agent。
- **视频剪藏 Phase 3 (Wave 3A)：策略层解析器（B站/YouTube/Vimeo/小宇宙）、内置浏览器与站点 Cookie 设置、内存 Trace 与即时资源回收（`packages/shared` · `packages/core` · `apps/desktop`）**：
  - `@clipopo/shared`：`VideoPlatformSchema` 与 `classifyClipUrl` 新增 `xiaoyuzhou`（`xiaoyuzhoufm.com/episode/...`）；新增纯函数 `normalizeBilibiliVideoUrl`（保留 `?p=N`、清洗追踪参数）。
  - `@clipopo/core`：预留多模态视频理解扩展点（`LlmImageInput`、`VisualContextProvider` 与 `LlmCompletionRequest.images?`，零运行时开销）。
  - 即时回收与字幕缓存管理：`blob-gc.ts` 新增 `reclaimUnreferencedBlobsNow`；中途取消导入/采集、释放原片及删除视频/音频文档时立即回收无引用的本地 CAS 文件；`VideoTranscriptCache` 新增 `getStats()` / `clearAll()` 并在设置页提供「清空字幕缓存」。
  - 内存步骤 Trace：`VideoJobDto.steps` 仅驻留内存（上限 24 条）并同步写入 `clipopo.log`（不入 SQLite），`VideoJobView` 展示「执行轨迹」及失败后的「内置浏览器登录/验证」快捷入口。
  - 新增「内置浏览器与站点 Cookie」设置分区（`browser-session-manager.ts`、`ipc-browser.ts`、`useBrowserSession.ts`、`BrowserSettingsSection.tsx`）：支持快捷打开 B 站/YouTube/抖音/小红书或任意域名完成登录/人机验证，按域名真实聚合展示 `persist:webclip` Cookie 并支持单站或全部清理。
  - 新增 `ytdlp-progress.ts`（`--newline` 实时解析下载百分比与速度、常见 403/412/登录/代理/DRM 中文错误引导）与 `apps/desktop/src/main/video/resolvers/` 策略注册表（`bilibili` / `youtube` / `xiaoyuzhou` / `generic-ytdlp`），重构 `RemoteVideoRunner` 支持小宇宙直链纯音频播客解析与下载。
- **视频剪藏：可点击视频任务状态页与完成后自动跳转正文（`apps/desktop`）**：
  - 新增 `VideoJobView.tsx`（复用 `ClipTaskView` 视觉规范），按任务类型（`local_file` / `url` / `embedded_backfill` / `regenerate_note`）展示 5 步阶段进度条、来源复制、实时流式进度/错误信息、取消/重试/移除及「返回原文档」按钮。
  - 扩展 `useVideoQueue` 管理 `activeJobId`；点击 `SidebarVideoJobs` 条目可在主画布查看实时状态（操作按钮阻止冒泡），当任务成功完成且正停留在任务状态页或无打开文档时自动无缝切换为生成的文档内容。
- **视频剪藏：流式 SSE 总结、动态超时/取消/可观测性与失败降级提示（`packages/core` · `apps/desktop`）**：
  - `@clipopo/core`：`DEFAULT_TRANSCRIPT_CHUNK_CHARS` 从 `12_000` 提高至 `32_000`（30~60 分钟视频单次 LLM 调用完成）；新增 `computeLlmSummaryTimeoutMs`（按字幕字数动态兜底 180s~600s）与 `computeAsrTimeoutMs`（按音频时长动态 180s~1800s）；`LlmCompletionRequest` 与 `AsrTranscriptionRequest` 支持 `signal`（纯结构化 `AbortSignalLike`）、`timeoutMs`、`idleTimeoutMs`、`stream` 与 `onStreamProgress`；`OfflineVideoNoteInput` 新增 `summaryDiagnostic`，AI 总结失败保留字幕时在文档头部明确提示原因。
  - `apps/desktop`：从 `openai-providers.ts` 拆出 `openai-llm.ts` 与 `openai-sse.ts`（保持再导出兼容），LLM 总结启用 `stream: true` SSE 流式解析 + 双超时（90s 空闲超时 + 动态总时长兜底，HTTP 400 不支持流式或网关返回 JSON 时自动回退），超时与用户取消不再盲目重试，并补充完整结构化日志；`dashscope-asr.ts` 与 `openai-providers.ts` 接入按视频时长动态超时与 `AbortSignal` 即时取消；`SidebarVideoJobs` 实时展示流式「思考中/撰写中（已生成 X 字）」进度与失败原因；`ipc-video.ts` 补齐重新总结与离线归档任务的真实文档标题。
- **视频剪藏 Phase 2 (Wave 2C)：本地视频三级字幕漏斗、多协议 ASR 工厂（含阿里云百炼 `paraformer-v2`）、中文结构化总结、始终带图抽帧、阅读器原生 `<details>` 折叠与「重新生成 AI 笔记」（`packages/core` · `apps/desktop`）**：
  - `@clipopo/core`：`summary-chunker.ts` 升级为默认中文输出的结构化提示词（一句话核心摘要 → 核心要点与章节详解 → 关键结论与行动项，支持 `hasTimestamps: false` 禁止编造时间轴）；`transcript-formatter.ts` 新增 `hasRealTranscriptTimestamps`、`buildCollapsibleTranscriptDetails` 及无字幕失败原因透传（`diagnostic`）。
  - `apps/desktop/src/main/video/`：按协议族抽象 ASR 工厂 `asr-factory.ts`（`openai_compatible` / `dashscope`，兼容旧配置自动推断），新增 `dashscope-asr.ts`（阿里云百炼 `getPolicy` 临时 OSS 直传 → `X-DashScope-Async` 异步任务 → 轮询拉取毫秒级逐句时间戳，`maxSingleFileBytes = 500MB` 免切片）；`openai-providers.ts` 的 ASR `testConnection()` 改为探测 `POST /audio/transcriptions`；`AiProvidersSettingsSection.tsx` 新增轻量「接口协议」下拉框。
  - `local-subtitle-extractor.ts` 向文档透传无音轨（如 DASH 纯画面流）/未启用 ASR/转写失败诊断（不做隐式同目录音频拼接）；`video-note-regenerator.ts` 在缺少 `durationSec` 时自动补探测并回填 `mediaManifest`；补全 `subtitle-parser.ts` ASS/SSA 解析、`ffmpeg-service.ts` 内嵌字幕与音频分片、`cas-blob-store.ts` `getExistingBlobFilePath`、`video-keyframes.ts`、`video-asr-chunker.ts`。
  - 升级 `LocalVideoImporter` 全流程跑完一次落库；新增 `VIDEO_REGENERATE_NOTE` IPC、preload 方法与 `VideoJobQueue` `regenerate_note` 任务类型；`MarkdownReader` 支持单块与跨空行多块 `<details><summary>` 原生折叠渲染并保持内部时间戳可点击跳转；`DocumentPropertiesCard` 为 `video_note` 提供风格切换与「重新生成 AI 笔记」入口。
  - 补全 `core`、`subtitle-parser`、`local-video-importer`、`remote-video-runner` 与 `DocumentCanvas` 单测。
- **视频剪藏 Phase 2 (Wave 2B)：端到端 Runner 串联、统一 URL 分流、内嵌视频回填、时间戳跳转与可逆归档（`apps/desktop`）**：
  - 扩展视频 IPC 与 preload 契约（`video-ipc-schemas.ts`、`ipc.ts`、`preload/index.ts`），新增 `VIDEO_ENQUEUE_URLS`、`VIDEO_ARCHIVE_MEDIA`、`VIDEO_RELEASE_MEDIA`，扩展任务阶段与来源类型（`local_file` / `url` / `embedded_backfill`）。
  - 新增 `video-transcript-resolver.ts`（转写缓存命中 → B站直连字幕 → `yt-dlp` 字幕 → `notes_only`/`full_archive` 按需音轨提取 + SHA-256 去重 ASR，以及 BYOK LLM 总结与 `[Screenshot-MM:SS]` 关键帧抽帧入 CAS）、`remote-video-runner.ts` / `remote-video-embedded.ts`（独立视频笔记与内嵌视频异步回填、`needs_confirm` 安全阀、DRM/403 失败隔离、`releaseArchivedVideo` 可逆释放原片）和 `video-subsystem.ts` 装配工厂。
  - 扩展 `VideoJobQueue`（抽取 `video-job-builders.ts` 保持单文件简洁）调度本地导入、视频 URL 与内嵌回填三类任务；`ClipService` 在保存 `article_clip` 后通过 `onEmbeddedVideosDiscovered` 触发非阻塞后台回填。
  - 渲染层打通完整体验：`CaptureModal` 自动按 `classifyClipUrl` 分流网页与视频链接；新增 `SidebarVideoJobs` 展示视频队列进度与操作；`MarkdownReader` / `DocumentCanvas` 支持 `[MM:SS](#t=秒)` 点击定位本地 `<video>` 或跳转平台深链接；`MarkdownMedia` 在归档/待确认卡片提供「离线保存原片」与「释放原片」按钮（向后兼容既有 SSR 断言）。
  - 新增 `remote-video-runner.test.ts` 并补全 `video-job-queue.test.ts` 与 `DocumentCanvas.test.tsx` 测试用例。
- **视频剪藏 Phase 2 (Wave 2A)：Antigravity 风格设置页、BYOK 加密配置、SQLite `v3` 转写缓存与字幕/yt-dlp 引擎（`apps/desktop`）**：
  - 桌面端 SQLite 升级至 `v3`（`migrations.ts`），新增仅本地落盘的 `video_transcript_cache` 表与 `VideoTranscriptCache`；`clip-session.ts` 新增 `getClipSessionCookieHeader` 与 `exportClipSessionNetscapeCookies` 复用登录态 Cookie。
  - 参考 `bilinote-ts` 以符合 `clipopo` 分层与严格 TS 规范重写核心后端引擎（`apps/desktop/src/main/video/`）：`subtitle-parser.ts`（VTT/SRT/JSON3 + 滚动字幕去重）、`bilibili-subtitles.ts`（`b23.tv` 跳转、分 P `cid`、人工中文优先）、`ytdlp-service.ts`（显式 `--ignore-config` / `--ffmpeg-location` / `--js-runtimes` / `--referer` / `--proxy` / 临时 Cookie 清理、H.264 优先画质选择器）、`openai-providers.ts`（原生 `fetch` 零新依赖实现 `LlmPort` / `AsrPort`，兼容 `o1/o3` `temperature` 去参重试与连接测试）。
  - 扩展 `VideoSettingsStore`（`safeStorage` 加密存储 BYOK LLM/ASR API Key + 网络代理）、`video-ipc-schemas.ts`、`ipc-video.ts`（新增 `VIDEO_TEST_AI_CONNECTION`）与 `useVideoSettings.ts`。
  - 新增双栏宽敞设置页面 `SettingsPage`（`account` / `sync` / `video` / `ai` / `toolchain` 五大分区，支持三档预设卡片、防爆安全阀阈值、代理与 BYOK 密钥配置/测试连接、工具链状态与路径覆盖），整体退役旧 `AuthSettingsModal.tsx` 与 `VideoSettingsTab.tsx` 并在 `Sidebar` 底部补齐设置入口。
  - 补全 `subtitle-parser`、`bilibili-subtitles`、`ytdlp-service`、`openai-providers` 与 `video-transcript-cache` 单测，并更新 `local-store.test.ts` 的 `user_version = 3` 断言。
- **视频剪藏 Phase 1：跨平台 Runner 底座、本地视频导入与装饰性动图分流（`packages/capture-engine` · `packages/clip-engine` · `apps/desktop`）**：
  - 扩展 `packages/capture-engine`（`profiles.ts`、`snapshot-collector.ts`）与 `packages/clip-engine`（`media-pass.ts`）：新增 `wistia`/`loom` 嵌入主机支持，标注 `<video>` 时长（`durationSec`）并区分装饰性循环短片（`role: 'decorative'`）与内容型视频（`role: 'content'`、`archiveState: 'metadata_only'`）；`media-archiver.ts` 对装饰性短片静默归档入本地 CAS，渲染层 `MarkdownMedia.tsx` 以静音循环形式播放。
  - 在 `apps/desktop/src/main/video/` 落地 Local Video Runner 底座：`process-runner.ts`（Win `taskkill /T /F` / macOS 进程组强杀、`windowsHide: true`、`PYTHONUTF8=1`、超时与 `AbortSignal`）、`video-settings-store.ts`、`toolchain-resolver.ts`（`override` > `user_data` > `bundled` > `path` 四级解析、macOS `chmod 755` 自检、含 `js-runtime`）、`ffmpeg-service.ts`、`local-video-importer.ts`（流式入 CAS + 封面抽取 + 无 `ffprobe`/`ffmpeg` 优雅降级）及与文章队列解耦的 `video-job-queue.ts`；在 `env.ts` 集中提供工具覆盖路径与子进程基础环境变量。
  - 新增 `apps/desktop/src/shared/video-ipc-schemas.ts`、`apps/desktop/src/main/ipc-video.ts` 及 preload 暴露；渲染层新增 `useVideoQueue.ts`、`useVideoSettings.ts`、`VideoSettingsTab.tsx`（三档预设、画质上限、四工具链状态检测与手动覆盖），在 `CaptureModal` 增加「导入视频」入口并在 `AuthSettingsModal` 新增「视频与工具链」标签页。
  - 补全 `capture-engine`、`clip-engine`、`clip-service`、`process-runner`、`toolchain-resolver`、`local-video-importer` 与 `video-job-queue` 单元测试。
- **视频剪藏 Step 0：架构定稿、共享契约与核心纯逻辑（`docs` · `packages/shared` · `packages/core`）**：
  - 新增 `docs/adr/0007-video-clipping-and-local-runner.md` 与 `docs/flows/video-note-local-runner.mmd`，并同步更新 `docs/spec.md`：固化「独立 `video_note` + 图文内嵌视频异步回填」双形态管线、L1（`yt-dlp` 跨站嵌入解耦）/L2（干净清单嗅探）/L3（仅手动）/L4（降级卡片）四层策略、三档意图预设（`lightweight` / `notes_only` / `full_archive`）与三道防爆安全阀、以及 Win/Mac 双端内置二进制（含 `js-runtime`）四级路径解析规范（零 PostgreSQL 迁移）。
  - 扩展 `packages/shared/src/clip.ts`（`CAPTURE_DOM_ATTRS` 增 `mediaDuration`/`mediaDecorative`，`CaptureMediaHintSchema` 与 `MediaAssetSchema` 向后兼容新增 `durationSec`/`role`/`archiveState`），并新增 `packages/shared/src/video.ts` 与 `video.test.ts`（视频预设/安全阀/工具链状态契约、`classifyClipUrl` 分流、`[MM:SS](#t=秒)` 时间戳与平台深链接工具、`evaluateVideoAutoArchive` 决策函数）。
  - 扩展 `packages/core/src/ports.ts`（新增 `AsrPort`、`ExternalToolName` 纳入 `'js-runtime'`、`ToolchainResolverPort` 新增 `probeTool`），并新增 `packages/core/src/video/`（`transcript-formatter.ts` 离线时间轴与 `<details>` 折叠块、`summary-chunker.ts` 分块总结编排、`screenshot-markers.ts` 关键帧标记解析与替换）及 `video.test.ts`。
- **桌面端剪藏开发期 Debug Dump 快照落盘（`apps/desktop`）**：
  - 在 `apps/desktop/src/main/env.ts` 新增 `CLIPOPO_DEBUG_DUMP_CLIP` 开关与 `resolveDebugDumpEnabled`（开发态默认开启、打包版默认关闭，支持环境变量显式覆盖）。
  - 新增 `apps/desktop/src/main/clip/clip-debug-dumper.ts` 并在 `electron-capturer.ts` / `clip-service.ts` / `index.ts` 接入：每次剪藏（无论成功还是清洗/异常失败）在 `<userData>/debug-clips/<时间戳>-<域名>-<短ID>/` 落盘 `captured.html`、`debug-report.json`（含 `cleanSource`、`rule`、`diagnostics`、`metaHints`/`mediaHints` 及媒体归档明细）、`output.md` 与 `page.png` 窗口截图（自动保留最近 20 次并在主进程日志输出 `dumpDir` 路径，零 UI 与 IPC 改动）。
- **桌面端后台串行采集队列与任务状态视图（`apps/desktop`）**：
  - 新增纯内存串行 FIFO 调度器 `ClipQueueService`（`apps/desktop/src/main/clip/clip-queue-service.ts`）与批量 URL 解析工具 `clip-urls.ts`，支持多条链接/分享文案入队、队列内自动去重、单任务实时进度推送（`CLIP_QUEUE_UPDATE`）、单独取消排队/运行中任务、失败重试与移除，并在退出时安全中止采集窗口（不提前写入 `documents` 表，不污染云同步、镜像与全文搜索）。
  - 升级 `CaptureModal` 为多行 `<textarea>`，提交后立刻关闭弹窗后台运行；在 `Sidebar` 顶部融合展示排队中/采集中/需验证/失败任务项；新增 `ClipTaskView` 展示阶段进度条与操作按钮；入队不打断当前阅读，仅当正停在任务状态页时在完成后自动无缝切换为正式文章。
- **剪贴板粘贴三态分流器与 Codec/Schema 契约对齐（`apps/desktop`）**：
  - 将 `extensions.ts` 中的 `code` mark 切换为显式 `@tiptap/extension-code`（`Code.extend({ excludes: 'code' })`），允许行内代码与粗体/斜体/删除线/链接等样式按 CommonMark 规范共存，修复粘贴含 ``**`code`**`` 的标准 Markdown 时触发 `Invalid collection of marks for node text: bold,code` 并静默回退为乱码纯文本的问题；`markdown-paste.ts` 的 `catch` 分支改为 `console.error` 显式暴露异常。
  - 修复 `mdast-to-doc.ts` 的 Schema 合规问题：将块级 `mediaBlock` 的链接 `href` 从 `marks` 迁至 `attrs.href`（`media-nodes.ts`、`doc-to-mdast.ts`、`MarkdownReader.tsx` 同步对齐）、`withMark`/`extras` 对重复 mark 去重、空文本节点守卫；在 `markdown-codec.test.ts` 中对所有用例强制执行真实编辑器 `schema.nodeFromJSON(doc).check()` 及逐块校验门禁。
  - `markdown-paste.ts` 的布尔门控升级为 `paste-classify.ts` 纯函数三态分类器（`markdown` / `codeBlock` / `default`）：`<pre>` 包装剪贴板（IDE / 终端 / AI「复制」按钮来源）整体转代码块并携带 `language-*` 语言，结构性强特征在场时放行为 Markdown 解析（保住 VS Code 复制 `.md` 文件的现行行为）；强 Markdown 特征改按 Typora 语义一律走源码解析，并以「富 HTML 逐字包含特征行」否决网页展示源码场景（框选渲染页代码块不再被 `# 注释` 误判为标题），Mermaid 围栏与 `$$` 块为不可否决的硬信号；无富 HTML 的多行纯文本按保守代码特征阈值（≥2 个结构信号）自动转代码块，缩进不计全角空格，中文缩进段与聊天记录不受影响。
  - 本轮反转了上一阶段「收紧为高置信度强信号」对双表示剪贴板（Markdown 源码 + 渲染富 HTML）选择富 HTML 路径的取舍：实测该取舍导致 AI 对话「复制」粘贴时 Mermaid 块被富 HTML 路径吞掉（`text/html` 中 Mermaid 只剩渲染 `<svg>`，源码不可恢复）。补齐 10 例分类测试矩阵（含 AI 终端输出 fixture、VS Code `.md`/Python 场景、教程页逐字否决、全角缩进段误伤防护）。
- **编辑引擎治本重构：remark/unified 编解码底座 + 读写解耦（`apps/desktop`）**：
  - 修复 `callout-transform.ts` 归一化 Bug：`walkNode` 把 blockquote 转成 `clipopoCallout` 时误用未剥离的原 children，导致 `[!TYPE]` marker 泄漏进 callout 正文（阅读/编辑态正文首段显示原始标记），且 roundtrip 不幂等（首次序列化 marker 从 1 繁殖为 2）。改为递归归一化 `extractCallout` 重建的 children（嵌套 callout 仍生效），并在 codec 测试补「正文不残留 marker」与「二次 roundtrip 幂等」断言。
  - 卸载 `@tiptap/markdown`，新建 `markdown-codec`（`unified` + `remark-parse`/`remark-gfm`/`remark-math`/`remark-frontmatter`/`remark-stringify` 全局单一处理器），以 `mdast ↔ ProseMirror doc JSON` 纯函数双向转换取代官方包；未建模语法（Frontmatter / HTML 块 / 脚注定义）经 `rawMarkdownBlock` 原子节点按 `position` 源码切片无损透传；mdast 解析带 LRU(8) 缓存供阅读器、目录与编辑器共享；行内公式按严格守卫从文本节点切分（杜绝 `$100 and $200` 误判），并还原 mdast 对非实体形态 `\&` 的保守转义。
  - 整体退役旧补丁层 `sanitize-doc-json.ts`、`clipopo-paragraph.ts`、`clipopo-media-node.ts`、`text-marks.ts`；媒体节点拆分为 `inlineImage`（`inline: true`、可挂 link mark 的可点击图片）与 `mediaBlock`（块级 `media://` 实况/视频/音频/嵌入卡片），根治 Paragraph 拆包崩溃源头。
  - 读写解耦：阅读态渲染轻量 `MarkdownReader`（零 Tiptap 开销、绝不触碰 `contentMd`），编辑态按需挂载 `EditorPanel`（编辑器恒 `editable = true`，消灭 `setEditable` 双态同步与 NodeView 陈旧 `isEditable`）；`DocumentErrorBoundary` 对阅读器与编辑器做局部降级，杜绝单篇文档渲染异常引发整窗白屏。
  - 编辑会话管线：`onUpdate` 仅做 O(1) 判脏（`editGen`）与 slash 检测，Markdown 序列化只发生在保存/源码切换边界；`flushSave` 经单文档 Promise 链串行化并由 `editGen` 守护保存期间新编辑不丢；静默自动保存走 `refreshDocList` 轻量刷新替代并发 6 路 IPC 的 `refreshAll()`；TOC 双轨统一为 codec 派生（`heading-N` id 两端共用），弃用正则扫文本。
  - 安全与稳定性：Electron 主窗口补 `setWindowOpenHandler` / `will-navigate` 导航护栏（剪藏外链经 `shell` 系统浏览器打开）；Mermaid 升级正式版 13.0.0 并收敛为 `securityLevel: 'strict'` + DOMPurify SVG 净化 + 全模块串行渲染队列（消除并发 `initialize` 竞态）；`markdown-paste.ts` 收紧为高置信度强信号特征识别。
  - 配套收口：auth 域回调抽 `clipopoAuthActions.ts` 工厂（`useClipopoApp.ts` 回归 350 行内）；`DocNode → JSONContent` 在 Tiptap 边界显式收窄，保持 codec 层 `readonly` 纯度。
  - 独立只读终审后处置：修复保存失败丢稿路径（`App.tsx` 切文档/退出编辑与 `EditorPanel.tsx` 完成编辑三处在 `flushSave` 返回失败时留在编辑现场、不再静默卸载编辑器）；新增 `ADR-0006` 记录自研 codec + 读写解耦决策并将 `ADR-0004` 标记 Superseded。
- **统一媒体模型去双轨、共享 URI/MIME 常量与死代码清理（Phase 3：`packages/shared` · `packages/core` · `packages/clip-engine` · `apps/server` · `apps/desktop`）**：
  - 在 `packages/shared/src/media-uri.ts` 收敛 `MAX_CLOUD_BLOB_BYTES`（25MB）、`parseBlobUriHash`、`parseMediaRefId`、`formatBlobUri`、`formatClipopoBlobUri`、`extractBlobHashesFromMarkdown`、`extractBlobHashesFromMediaManifest`、`collectDocumentAssetHashes` 与 `replaceMarkdownMediaRefs`，并新增 `media-uri.test.ts` 单测。
  - 废除 `CleanResultSchema` 中的 `usedImages[]` 与 `CleanUsedImage` 历史双轨字段及 `clip-engine` 未使用的 `rewriteMediaRefs` / `options.mediaMap`，统一以 `media: MediaAsset[]` 作为唯一清洗媒体输出。
  - 将 `core`、`server`（`body-limit.ts`）与 `desktop`（`ipc-schemas.ts`、`clip-session.ts`、`media-archiver.ts`、`blob-refs.ts`、`md-mirror.ts`、`markdown.ts`、`clipopo-media-node.ts`）的 25MB 上限、URI 正则解析及 `guessMimeFromPath` 推断统一收口至共享模块。
- **全仓切换至 `SiteSpec` 单一事实源与 `/v1/clip/site-specs` 全量热更新（Phase 2：`packages/shared` · `packages/core` · `packages/capture-engine` · `packages/clip-engine` · `apps/server` · `apps/desktop`）**：
  - 废除 `@clipopo/shared` 旧 `CleanRule` / `ClipRulesResponse` 契约与 `CleanStrategy` 旧值，将 `CoreSyncEngine` 规则缓存及云端同步端口全面切换为 `SyncCachedSiteSpecs` 与 `getSiteSpecs`。
  - 重构 `@clipopo/capture-engine`：移除分散的 `sites.ts` 硬编码，改由 `@clipopo/site-specs` 驱动探针与软弹窗脚本，并将小红书 `__INITIAL_STATE__` 抽取器拆分为按 `stateExtractorId` 索引的 `extractors/registry.ts` 注册表。
  - 重构 `@clipopo/clip-engine`：移除 `builtin-rules.ts`、`router.ts`、`validate-rules.ts` 重复规则，将 `SiteAdapter` 纯化为按 `id` 索引的 DOM Hook（抽取公共 `dom-helpers.ts`），并将 `blocked-guard.ts` 收敛至 `@clipopo/site-specs` 默认风控/登录常量。
  - 将服务端 `RuleRegistry` 与 `GET /v1/clip/rules` 升级为 `SiteSpecRegistry` 与 `GET /v1/clip/site-specs`（兼容 `CLIP_SITE_SPECS_DIR` 与 `CLIP_RULES_DIR`），桌面端 `capture-gates.ts`、`electron-capturer.ts`、`clip-service.ts`、`local-store-kv.ts`（`cached_site_specs`）及 `CloudApiClient` 同步接入全量 `SiteSpec` 缓存与热更新。
- **统一声明式站点规格与媒体模型架构收敛（Phase 1：`docs/adr/0005-unified-site-spec-and-media-model.md` · `packages/shared` · `packages/site-specs`）**：
  - 落地 `ADR-0005`，明确「统一声明式 `SiteSpec` + 运行时分层 Hook + 统一媒体 URI 模型」三阶段演进目标，并规划后续将 `/v1/clip/rules` 直接升级为 `/v1/clip/site-specs`、移除 `CleanResult.usedImages[]` 双轨输出。
  - 在 `packages/shared/src/site-spec.ts` 新增 `SiteSpecSchema`、`SiteSpecOverrideSchema`、`SiteSpecsResponseSchema` 与 `ScrollPresetSchema` 契约，并在 `site-spec.test.ts` 补全校验单测。
  - 新增零运行时依赖包 `@clipopo/site-specs`（`packages/site-specs`），统一内置 10 个站点的抓拍/门控/清洗声明式目录（`BUILTIN_SITE_SPECS`）、默认风控/登录常量（`defaults.ts`）、URL/Host 特异性匹配器（`matcher.ts`）与按站点 ID 增量合并/覆盖校验逻辑（`merge.ts`），并在 `eslint.config.mjs` 与 `AGENTS.md` 收紧依赖边界（禁止 `core` / `desktop-preload` / `desktop-renderer` 引入）。
- **Tiptap v3 编辑器扩展语法补齐与 ProseMirror Schema/CSP 修复（Phase 2：`apps/desktop`）**：
  - 接入 `katex` 与自定义 `inlineMath`/`blockMath` 节点（支持 `$...$` / `$$...$$` 渲染、输入规则与行内/块级公式原地编辑），并在渲染器 CSP 中放行 `font-src 'self' data:`。
  - 接入 `mermaid`（`securityLevel: 'strict'`、按需懒加载、主题联动）与 `CodeBlockView` 分栏/预览/源码切换；支持 Obsidian/GitHub 风格 `> [!NOTE]` Callout 节点（可切换类型与编辑标题）；接入 `Highlight`（`==...==`）、`Subscript`（`<sub>`）与 `Superscript`（`<sup>`）并在 `markdown-roundtrip.test.ts` 补齐双向往返测试。
  - 修复 `ClipopoMediaNode.renderHTML` 在 `StrictMode` 卸载重建期间输出裸 `<img src="media://...">` 触发浏览器 CSP 拦截报错的问题，改为输出 `span[data-clipopo-media-src]` 占位并将 `blob://` 解析为 `clipopo-blob://blob/...`。
  - 基于 `Paragraph.extend` 实现 `ClipopoParagraph`（禁止将独占一行的内联 `image` 拆裸为 `doc`/`listItem` 直接子节点），并在 `useMarkdownDocumentEditor.ts` 加载与切换入口显式经过 `parseSafeMarkdownDoc` / `setSafeMarkdownContent`（`sanitizeProseMirrorDocJson`）归一化空文档、空引用、冲突 Mark 等非合规结构，同时稳定 `EditorBubbleMenu` 属性引用，修复 `Called contentMatchAt on a node with invalid content` 运行时崩溃。
  - 修复 `CodeBlockView` 在阅读态卸载 `<NodeViewContent>` 导致 Mermaid 源码泄漏到图表上方、以及 `sourceView` 退出/切换阅读态时未回写编辑器的缺陷；新增 `markdown-paste.ts` 智能识别粘贴板 Markdown（兼容含 `<svg>` 渲染 HTML 的富文本粘贴）并经 Schema 归一化后插入。
  - 在 `ClipopoParagraph` 覆写 `renderMarkdown` 移除连续空段落的 `&nbsp;` 占位输出（同时保留读取兼容），并新增 `clipopo-code-block.ts` 按 CommonMark 规范动态计算反引号围栏长度（`max(3, maxRun + 1)`），彻底避免代码块内嵌三反引号导致的围栏错位与吞噬后续 `mermaid` 块问题。
- **统一 Tiptap v3 Markdown 读写编辑器（Phase 1：`docs/adr/0004-markdown-editor-tiptap.md` · `apps/desktop`）**：
  - 落地 `ADR-0004`，使用 `@tiptap/react` + 官方 `@tiptap/markdown` 统一阅读态（`editable=false`）与编辑态（原地解锁 `editable=true`），继续以 `contentMd`（`blob://` + `media://`）+ `mediaManifest` 为唯一持久化真相，移除 `react-markdown` / `remark-gfm`。
  - 新增桌面端本地图片入库 IPC `clipopo:blobs:ingest-image`（严格栅格图片 MIME 白名单与 `<= 25MB` 限制），支持编辑器内粘贴、拖拽或 `/` 菜单插入本地图片自动写入 CAS 并生成 `blob://<sha256>`。
  - 实现自定义 `ClipopoMediaNode`（双向保留 `blob://` 与 `media://`，通过 `ReactNodeViewRenderer` 复用 `MarkdownMedia` 渲染实况图/视频/嵌入卡片并支持删除与拖拽调序）、`CodeBlockView`（`lowlight` 语法高亮 + 语言切换 + 一键复制）、GFM 表格操作栏、任务列表、悬浮气泡菜单、`/` 斜杠菜单、1.5s 防抖静默自动保存 + `Ctrl+S`，以及全画布源码视图切换；新建笔记默认进入编辑态。
- **桌面端 Markdown 实况图播放修复（`apps/desktop`）**：
  - 在 `apps/desktop/src/renderer/index.html` 的 CSP 策略中补充 `media-src 'self' clipopo-blob: data: blob: https: http:`，修复未显式放行 `media-src` 时 `<video>`/`<audio>` 回退到 `default-src 'self'` 导致点击「播放实况」黑屏/无法播放的问题。
  - 在 `apps/desktop/src/renderer/src/components/MarkdownMedia.tsx` 与 `styles.css` 隔离实况播放/失败/重试状态并增加视频加载失败提示与 `?retry=` 重试能力，同时补全 `security.test.ts` 与 `DocumentCanvas.test.tsx` 回归测试。
- **Capture Engine v2、真实浏览器环境对齐、小红书实况图与防误存守卫（`packages/shared` · `packages/capture-engine` · `packages/clip-engine` · `apps/desktop` · `docs`）**：
  - 在 `packages/shared/src/clip.ts` 新增 `extractHttpUrlFromInput`（支持从 App 分享文案提取 `http/https` 链接并完整保留 `xsec_token` 等鉴权参数），并向后兼容扩展 `CaptureMetaHintsSchema`（`author`/`published`/`description`）及 `live_photo` 的 `motionUrl`。
  - 在 `packages/capture-engine` 新增声明式站点采集规格 `SiteCaptureSpec`（`sites.ts`）、三级门禁与就绪探测器 `buildProbeScript`/`buildDismissModalScript`（`probe.ts`：区分访客重定向过渡态、可静默关闭的软弹窗、与硬登录墙/反爬挑战），以及 `buildStateExtractorScript`（`state-extractor.ts`：在删 `<script>` 前提取小红书 `window.__INITIAL_STATE__` 全量图集、LivePhoto 动图流与视频源）。
  - 在 `packages/clip-engine` 新增 `blocked-guard.ts` 禁止将 `/login` 或登录弹窗页面降级洗成笔记入库；修复 `clip.ts` 中覆盖/缓存规则静默跳过 `SiteAdapter` 预处理的缺陷；新增 `xiaohongshu-adapter.ts` 融合 `mediaHints` 补全轮播图与实况图，并在 `media-pass.ts` 输出 `live_photo` 资源。
  - 将 `apps/desktop/src/main/clip/` 拆分为 `clip-session.ts`（动态剔除 `Electron/` 的真实 Chrome UA 保证 `User-Agent` 与 `Sec-CH-UA` 一致、代理与媒体流抓取）与 `electron-capturer.ts`（短链与访客跳转等待、软弹窗自动清理、硬门禁弹窗与登录后自动回跳目标页、支持取消）；扩展 `media-archiver.ts`、`CaptureModal.tsx`（分享文案粘贴 + 四阶段实时进度 + 取消）与 `MarkdownMedia.tsx`（LivePhoto 动图交互播放）。
- **微信公众号 (`mp.weixin.qq.com`) 剪藏漏图与 1×1 SVG 占位图修复（`packages/capture-engine` · `packages/clip-engine`）**：
  - 修复 `snapshot-collector.ts` 将未加载微信 `<img>`（`src="data:image/svg+xml,..."`、`naturalWidth=1`）冻结为 `1×1` 尺寸、以及 `preprocess.ts` / `media-pass.ts` 将其当作追踪像素误删的问题；同步提高桌面端懒加载滚动上限 `maxScrollSteps` 至 `60`。
  - 修复 `imgSrcFallback` 遇到 `data:`/`blob:` 占位 `src` 时不回退推广 `data-src`/`data-backsrc` 的缺陷；保护 `#js_content` 及懒加载图片上的 `visibility: hidden`/`opacity: 0` 不被抓拍层和 `Defuddle` 误删，并在 `snapshot-collector.ts` 与 `weixinAdapter` 中抢救 `<svg>`/空容器 `background-image` 内容图。
- **桌面端/云端富媒体清单全链路接入与 UI/镜像落地（Phase 2：`packages/shared` · `packages/core` · `apps/desktop` · `apps/server`）**：
  - 在 `packages/shared/src/document.ts`、`packages/core`（`sync-ports.ts`、`sync-batch.ts`）、`apps/desktop`（SQLite `v2` 迁移 `media_manifest_json` + IPC DTO）与 `apps/server`（Drizzle `0001_add_document_media_manifest.sql` + `PgDocumentRepository`）全链路打通 `mediaManifest` 持久化、增量同步与 Blob GC/补洞引用保护。
  - `apps/desktop/src/main/clip/electron-capturer.ts` 切换至 `@clipopo/capture-engine`（移除旧 `capture-script.ts`），新增 `media-archiver.ts` 将正文图片及视频封面图拉取入 CAS 并持久化 `mediaManifest`。
  - `apps/desktop/src/main/mirror/md-mirror.ts` 支持 `media://` 引用在 Obsidian 导出中的分层降级（本地视频嵌入 / 远程视频封面跳转 / 嵌入视频链接）；渲染层新增 `MarkdownMedia.tsx` 渲染本地视频 `206` 流式播放器及远端视频/嵌入卡片。
- **洁净室抓取引擎与四段式清洗管线重构（Phase 1：`docs` · `packages/shared` · `packages/capture-engine` · `packages/clip-engine`）**：
  - 新增 `docs/adr/0003-capture-clean-engine-and-media-manifest.md` 并更新 `docs/flows/article-clip-two-phase.mmd`、`AGENTS.md` 与 `eslint.config.mjs` 边界规则。
  - 在 `packages/shared/src/clip.ts` 向后兼容扩展 `CAPTURE_DOM_ATTRS`、`CaptureProfileSchema`、`MediaAssetSchema`、`CleanDiagnosticsSchema` 及 `CleanRequest`/`CleanResult` 可选字段。
  - 新建零 `electron` / `node:*` / `linkedom` 运行时依赖的洁净室 `@clipopo/capture-engine`（支持 `desktop`/`mobile`/`extension` 档位、上限可控懒加载滚动、隐藏节点注解、`img.currentSrc` 宽高冻结、Open Shadow DOM 展开及 `<video>`/白名单 `<iframe>` 保留）。
  - 将 `packages/clip-engine` 重构为「预处理 -> 三级规则/TS 站点适配器/Defuddle 标准化内核（失败自动降级）-> 嵌套深度限深（<=4）+ `media[]` 富媒体提取 -> Markdown 渲染」四段式管线，同步适配 `apps/server/src/routes/clip.ts` 与 `apps/desktop/src/main/clip/clip-service.ts` 异步调用。
- **同步并发 `sync_seq` 串行化与推送幂等/单篇容错（`packages/shared` · `apps/server`）**：
  - 在 `packages/shared/src/document.ts` 导出统一限流上限常量（`SYNC_PUSH_MAX_DOCS`、`SYNC_PUSH_MAX_REVOKES`、`BLOB_CHECK_MAX_HASHES`），新增可选 `clientMutationId`、可选 `deviceId` 与单篇拒收结构 `rejected[]`（`SyncRejectedSchema`）。
  - 在 `apps/server/src/db/schema.ts` 为 `users` 新增每用户单调 `sync_seq`、`documents` 新增 `last_mutation_id` 并将 `documents.sync_seq` 改为事务分配；`PgDocumentRepository` 在单篇事务内先对用户行加 `FOR UPDATE` 锁再读写，按 `clientMutationId` 做幂等重放保护、缺行更新转为 `rejected`（不因单篇毒丸拖垮整批 500）。
  - `apps/server/src/routes/sync.ts` 统一使用 JWT 验签后的 `authUser.deviceId` 更新设备活跃时间，并为单篇推送意外异常兜底收入 `rejected[]`。
- **客户端分批推送、请求体限流与游标/文案解耦（`packages/core` · `apps/desktop` · `apps/server`）**：
  - `packages/core` 新增 `sync-batch.ts` 与 `sync-assets.ts`，`CoreSyncEngine` 按 `50` 篇分批推送文档、按 `200` 个分片调用 `/v1/blobs/check`，每篇携带 `clientMutationId` 并在遇到 `UNAUTHORIZED` 时通过结构化 `errorCode` 上报。
  - `apps/server/src/routes/body-limit.ts` 接入 `hono/body-limit`（认证与查重 `1MiB`、清洗 `12MiB`、同步推送 `20MiB`、Blob 上传 `25MiB`），超限时返回带 `x-trace-id` 的 `413 ResultEnvelope`。
  - `apps/desktop/src/main/db/local-store-kv.ts` 将 `sync_cursor` 与 `device_id` 缓存键按规范化 `serverUrl` + 用户隔离并自动迁移历史键；`local-store-sync.ts` 移除 `[冲突副本] ` 标题前缀改由 `Sidebar.tsx` 展示，`clipopoAppActions.ts` 根据 `errorCode` 渲染登录过期提示。
- **服务端全环境强制校验 `JWT_SECRET`（`apps/server`）**：
  - `apps/server/src/env.ts` 将 `JWT_SECRET`（至少 16 位）设为全环境必填，`apps/server/src/index.ts` 移除开发态随机生成临时签名密钥的兜底逻辑（避免热重启后旧 Token 失效），同步更新 `apps/server/src/health.test.ts`。
- **桌面端 SQLite 迁移合并为 `v1` 基线（`apps/desktop`）**：
  - 将 `apps/desktop/src/main/db/migrations.ts` 中开发期渐进的 `v1`/`v2`/`v3` 合并为统一 `v1` 基线建表（直接包含 `owner_user_id`、`local_rev` 与 `documents_fts` 触发器），同步精简 `local-store.test.ts` 验证。
- **云服务器生产部署加固与编排（`packages/shared` · `apps/server` · `apps/desktop` · `deploy` · `docs`）**：
  - `packages/shared/src/auth.ts` 与桌面端注册表单新增可选 `inviteCode`；`apps/server/src/routes/auth.ts` 落地 `ALLOW_REGISTRATION` 开关与恒定时间比对 `REGISTRATION_INVITE_CODE`。
  - `apps/server/src/auth/rate-limit.ts` 默认忽略未授权 `X-Forwarded-For` / `X-Real-IP`，仅在 `TRUST_PROXY=true` 时信任反代头；`apps/server/src/db/client.ts` 绑定 `pg.Pool` 空闲异常监听与 `ping()`；`apps/server/src/http.ts` 新增 `/ready` PostgreSQL 探针；`env.ts` 兼容 `PORT` 回退与 `S3_FORCE_PATH_STYLE`。
  - 通过 `drizzle-kit generate` 在 `apps/server/drizzle/` 生成正式 SQL 基线迁移并新增 `db:migrate` 与 `AUTO_RUN_MIGRATIONS` 自动迁移（测试夹具 `test-db.ts` 同步改用正式 SQL 迁移）。
  - 新增根目录 `Dockerfile`、`.dockerignore`、`docker-compose.prod.yml`、`deploy/prod.env.example`、`deploy/nginx/clipopo.conf.example`、`deploy/scripts/backup.sh` 与部署指南 `docs/deploy-vps.md`。
- **通用 DOM 正文提取器迁移至 `defuddle`（`packages/clip-engine`）**：
  - 将 `packages/clip-engine` 的通用兜底正文提取依赖从 `@mozilla/readability` 替换为 `defuddle`，移除 `readability.ts` 并新增同步离线包装器 `packages/clip-engine/src/defuddle.ts`（显式禁用 `useAsync`，提取前后运行 `imgSrcFallback` 保留懒加载图片，并更新回退规则名为 `defuddle`）。
- **多实例快捷启动与本机跨实例共享的登录档案记忆（`scripts` · `apps/desktop`）**：
  - 新增 `scripts/dev-desktop-instance.mjs` 与根目录快捷脚本 `dev:desktop:local`、`dev:desktop:cloud`、`dev:desktop:instance`，通过 `CLIPOPO_DEBUG_INSTANCE` 物理隔离本地库、CAS 缓存与日志，并在主窗口标题与侧边栏/设置弹窗顶部显示实例标识徽标。
  - 新增 `apps/desktop/src/main/storage/auth-profile-store.ts` 将 `(serverUrl, email, deviceName)` 及可选加密密码（复用 `safeStorage` `SecretCodec`，绝不向前端回传密码明文）持久化到 `%APPDATA%/clipopo-shared/auth-profiles.json` 实现本机多实例共享；扩展 IPC 通道与 `AuthSettingsModal` / `SavedAuthProfilesList`，支持记住密码、一键切换云端/本地账号、填入回填与删除记忆。
- **桌面端缺图云端按需回源、后台补洞与诊断日志（`apps/desktop`）**：
  - 新增 `CloudBlobResolver`（`apps/desktop/src/main/storage/cloud-blob-resolver.ts`、`cloud-blob-policy.ts`、`cloud-blob-backfill.ts`）统一协调按需回源与后台补洞：提供 Single-Flight 并发去重与限流（默认 4 并发）、按 `userId + serverUrl` 隔离的失败冷却表，并严格校验仅在已登录且被当前账号有效 `cloud_sync` 文档引用时才请求 `/v1/blobs/:hash`（`local_only` 与未引用 hash 绝不触网）。
  - `apps/desktop/src/main/storage/blob-protocol-handler.ts` 在 `GET` 本地 CAS 未命中时触发按需回源（支持 `?retry=` 绕过冷却），失败时附带 `cache-control: no-store` 与 `x-clipopo-blob-reason` 响应头，并在主进程 `logger` 记录结构化跳过/拉取/失败原因。
  - `SyncEngine.syncNow` 在同步后运行有限额的后台缺图补洞并刷新受影响文档镜像；`MdMirrorService.syncDocument` 按文档 ID 串行化写入以防并发覆盖；`MarkdownImage` 点击重试为 `clipopo-blob://` 附加 `?retry=<n>` 绕过缓存与冷却。
  - 在 `DocumentCanvas.tsx` 抽取 `memo` 化的 `ArticleMarkdownBody` 并直接传入稳定的 `MarkdownImage` 组件引用，配合 `useClipopoApp.ts` 的 `preserveIfUnchanged` 轮询去重，消除每 10 秒轮询导致的白屏闪烁与重复拉图请求。
- **桌面端图片渲染、`clipopo-blob://` 协议路径与防盗链抓图修复（`apps/desktop`）**：
  - 修复 `apps/desktop/src/renderer/src/components/DocumentCanvas.tsx` 中 `<ReactMarkdown>` 缺少 `urlTransform` 导致 `blob://` 与 `data:image/*` 被默认清洗置空的问题，在 `apps/desktop/src/renderer/src/utils/markdown.ts` 集中导出 `transformMarkdownUrl`（按 `img.src` 与链接 `href` 分类校验，继续拦截 `javascript:` 等危险协议）。
  - 将运行时自定义协议 URL 规范为 `clipopo-blob://blob/<sha256>` 以规避 Chromium `standard: true` 协议 63 字符 DNS hostname 限制，并在 `apps/desktop/src/main/storage/blob-protocol-handler.ts`（及 `blob-refs.ts`）同时兼容新旧路径与历史 host 形式。
  - 新增 `MarkdownImage` 组件与裂图占位样式，为外链 `https://` 图片默认启用 `referrerPolicy="no-referrer"` 并提供加载失败重试提示。
  - 新增 `apps/desktop/src/main/clip/image-fetch-policy.ts` 并在 `electron-capturer.ts` / `clip-service.ts` 透传文章 `finalUrl` 作为 `Referer`（经 `webRequest.onBeforeSendHeaders` 按需注入/剥离），提升知乎/微信等防盗链站点图片抓取成功率；补充组件渲染与策略单元测试。
- **工程工具链与基础设施升级（`chore` · `infra`）**：
  - 新增根目录 `.nvmrc`（`26`），将 `package.json` `engines.node` 升至 `>=24.0.0`、`engines.pnpm` 升至 `>=12.0.0`、`packageManager` 升至 `pnpm@12.29.0`，并将原 `.npmrc`（`auto-install-peers`、`engine-strict`）与 `onlyBuiltDependencies` 迁移至 `pnpm-workspace.yaml`（移除 `.npmrc`）。
  - 全仓 `typescript` 升级至 `^6.0.3`，`apps/desktop` 与 `apps/server` 的 `@types/node` 升级至 `^24.19.5`，`tsconfig.base.json` 及各子包 `tsconfig*.json` 编译目标与 `lib` 升级至 `ES2025`。
  - `docker-compose.yml` 与 `.github/workflows/ci.yml` 的 PostgreSQL 镜像升级至 `postgres:18-alpine`（挂载点更新为 `/var/lib/postgresql`），CI Actions 升级至 `actions/checkout@v7`、`pnpm/action-setup@v6`、`actions/setup-node@v7`（改用 `node-version-file: '.nvmrc'`）。

### 受影响模块矩阵

| 模块                   | 变更状态 | 主要改动                                                                                                                 |
| :--------------------- | :------- | :----------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`      | 契约扩展 | 导出批次上限常量、新增 `clientMutationId` / `rejected[]` / `inviteCode`、允许可选 `deviceId`                             |
| `packages/clip-engine` | 无变更   | -                                                                                                                        |
| `packages/core`        | 修复拆分 | 新增 `sync-batch.ts` / `sync-assets.ts`，实现分批推送/查重、幂等键与 `errorCode` 结构化                                  |
| `apps/desktop`         | 隔离解耦 | `serverUrl` 级 `sync_cursor`/`device_id` 隔离、去数据层中文文案、合并 SQLite `v1` 基线、注册页可选邀请码                 |
| `apps/server`          | 加固上线 | 串行 `sync_seq`、推送幂等、`bodyLimit`、`/ready` 探针、`TRUST_PROXY` 限流、注册控制与 `drizzle/` 正式 SQL 迁移           |
| `docs · infra`         | 部署上线 | 升级 Node/pnpm 12/TS 6.0/PG 18；新增 `Dockerfile`、`docker-compose.prod.yml`、Nginx 模板、`backup.sh` 与 `deploy-vps.md` |

---

## Stage 6: 阶段二本机验收 (2027-01-01)

### 阶段二接管、视频接力与手机分享

- 人工接管网页后，点击「继续采集」直接使用原验证标签的正文，不再开隐藏窗口重访。关页时快照仅暂存于本次接管的内存中，确认并复核租约后才交给服务端清洗。错页、验证页和空白页提示重新打开。快照移除表单的 CSRF 元数据。
- 修复 Linux.do 已显示主题标题和首帖时，正常页面的配置变量导致「继续采集」误报未读到正文的问题。保留验证表单、提示文字、验证标题及正文未加载时的拦截判断。
- 关闭验证页后，读取失败时在任务详情和主窗口直接说明原因，采集操作只显示「重新打开网页」。重开后清除旧提示，之前点击的继续操作不能提交新页面。
- 修复 Discourse 主帖图片旁显示残缺的 Markdown 链接。优先归档原图，保留题注和顺序。用 [3 篇 Linux.do 和 2 篇 V2EX 的快照](./reviews/2026-12-30-public-capture.md)复测入库、附件和同步。
- 自动采集的诊断记录区分导航、页面就绪和快照阶段。V2EX 主题页清洗排除右栏推广，保留正文图片、补充和回复。
- 受限文章、视频在原占位上重试，保留目录和标签。跨端已经写入正文或媒体时拒绝覆盖。云端指定的视频由电脑接管后才发现超过 120 分钟时，确认后仍由接管电脑继续。
- 已知时长且有可归属的时间轴或画面时，桌面总结可直接使用同步素材。点击时间点只定位唯一的正文音视频，多个不同媒体时提示无法确定目标。
- Android 系统分享在本机排队成功后提示链接数量和任务入口，随即返回来源应用。服务端接收结果仍在任务页查看。
- 关页读到正文才提示继续。Linux.do 原任务已保存，另用新版清洗结果在 Android 逐图核对 4 张原图、题注和顺序。小红书短链接管只认首次直接跳转的帖子，切到其他帖子时提示重新打开。
- 小红书和 RedNote 先按网页清洗，服务端确认唯一正文视频后沿用原任务和租约。电脑按媒体清单取视频，云端使用原播放器。保留原帖说明和话题文字，去掉话题长链接。图文、实况图和文章覆盖仍走网页流程。帖子标示超过 120 分钟也先确认。
- 电脑完整归档同时保留字幕和预览帧。仅提取笔记时，缺少可用时间轴且符合限制才临时下载抽帧。已有文章视频缺时长时，分析结果可补齐时长，保留原文。桌面两处完整重抓入口统一由服务端检查原版本与材料，防止覆盖时丢失内容。
- [Android 真机复测](./reviews/2026-12-30-public-capture.md)覆盖抖音、小红书、B 站、YouTube 分享后的时间轴，另用静音合成片验证前跳和回跳。纯云端公开站点完整率单独统计。

### 手机阅读器的原片定位

- 服务端本地存储的短期签名链接支持 HTTP 单段 Range 请求，手机阅读器可按时间点读取原片。桌面和服务端共用 `packages/core` 的字节范围解析。COS 仍使用原有直签地址。
- 触屏模拟和 Android 13 真机已验证前跳、回跳与持续播放。真机使用 641 秒的 B 站原片和隔离服务，生产 COS 仍待复测。
- 手机点时间或加载出错时，可为当前文档唯一播放器续签过期地址。连续点选只重新取一次地址，原页定位到最后一次点选的时间。用 30 秒有效期的本机服务在真机复测小红书和 YouTube。

### 桌面人工验证与继续采集

- 内置浏览器和原生模式沿用 Electron 默认 UA。回到已有标签时保留当前页面，避免重复加载。账号之间继续隔离。
- 关闭接管标签或浏览器窗口并读到正文后，主窗口提示可在截止时间前「继续采集」或「重新打开网页」。切换账号、退出应用和关闭普通网页不会触发。用户确认继续后，桌面再次核对接管权限。
- 受限文章可通过「查看任务」回到原任务。覆盖同来源的受限占位文档时复用原任务，单独另存仍可创建副本。原文已被更新时，旧占位任务的迟到结果不会覆盖正文。详见 [V2EX 复测记录](./reviews/2026-12-30-public-capture.md)。

### 视频笔记分析、恢复与真机复测

- 手机可用已同步的时间轴和画面发起 Flash / Pro 总结，打开任务时刷新笔记。已有视频在阅读页定位播放，只有来源时可按支持的站点跳转。桌面和手机只提取能归属到选定媒体的材料。
- 服务端在预留与结算时核验来源和授权上限。中止后重提不会被旧请求覆盖。完整结果可直接打开，已有分析被删除或改写后，材料和检查点仍可用时可确认 0 分另存。
- 下载电脑按账号和任务保护超过 25 MiB 的本机原片，接力或同步延迟后核对版本与来源再关联。重抓缺少原有材料时拒绝覆盖。只有封面时不会生成空笔记，只有一帧时会提示。
- [Android 13 真机分享复测](./reviews/2026-12-30-public-capture.md)共 25 条，公开站点完整率仍未达标。另测 Mac 直接接单、转云端接力和人工接管超时。真实百炼验证覆盖语音转写、两档图文接口和手机单帧总结。

### 手机分享视频与跨设备接力

- 电脑和云端可领取独立视频任务。采集字幕、预览帧或原片后保存检查点，换机可继续提交。服务端验证租约、来源、归属和覆盖版本，缺失素材会标出，全部缺失时明确失败。
- 已知时长超过 120 分钟时等待本人确认或取消。手机与桌面均能处理，直接导入和粘贴链接也会提示。确认采集不会扣分。详见[视频接力](./flows/video-relay.mmd)。

### 从原片转写和总结

- 桌面可直接使用已下载原片，超过 120 分钟先确认。按需分段压缩音频、提取关键帧或结合时间轴生成 Flash / Pro 总结。确认前展示素材和积分上限。
- 服务端核对媒体及授权，按步骤结算，失败重试复用已付结果。视频笔记追加时间轴并保留快照，文章视频或并发编辑时另存。详见[操作说明与真实联调记录](./ai-credits.md)。

---

## Stage 5: P1 加固、P2 架构上提与视频笔记前置基建 (2026-12-10)

### 目标与背景

- 完成 P1 稳定性、安全边界与可观测性批量加固，并推进 P2 架构上提与视频笔记前置基础设施（大视频本地流式播放、大文件同步跳过、本地跨账号安全 Blob GC、列表轻量化与 SQLite FTS5 全文检索、服务端强制 PostgreSQL + CORS、跨端统一异常模型与 MIME 映射）。

### 关键变更

- **CAS 存储 Windows 句柄与并发竞态修复**：
  - `apps/desktop/src/main/storage/cas-blob-store.ts` 在流式写入失败时显式销毁并等待读写流关闭后再删除 `.tmp-*`，同时处理并发相同 hash `rename` 碰撞，补齐 `cas-blob-store.test.ts` 中途断流清理与并发去重单测。
- **剪藏窗口与外链 SSRF 防护**：
  - 新增 `apps/desktop/src/main/clip/capturer-security.ts`（及 `capturer-security.test.ts`），校验仅允许公网 `http:`/`https:` URL，拦截 `localhost`/`.local`/`.internal`/回环/内网/Link-Local/IPv4-mapped IPv6 地址。
  - `apps/desktop/src/main/clip/electron-capturer.ts` 禁用弹窗（`setWindowOpenHandler`）、拦截 `will-download` 与不安全 `will-navigate`、在 `loadURL` 失败时跳过无效等待，并在 `finally` 恢复 `system` 代理。
- **云同步完整性、Trace 透传与 401 过期处理**：
  - `apps/desktop/src/main/sync/cloud-client.ts`（及新增 `cloud-client.test.ts`）移除死代码，为全部请求注入 `x-trace-id`，下载 Blob 时校验 `sha256`，并将 HTTP 401 映射为 `UNAUTHORIZED`。
  - `apps/desktop/src/main/sync/sync-engine.ts`（及 `sync-engine.test.ts`）遇到 `UNAUTHORIZED` 时安全清理过期本地会话并停止无效重试。
- **渲染层 Hook 状态同步与 IPC 异常兜底**：
  - 拆分 `apps/desktop/src/renderer/src/hooks/clipopoAppActions.ts`（及 `clipopoAppActions.test.ts`），修复 `setDefaultSyncPolicy` 后未刷新列表、`logout` 忽略返回状态，以及 `useClipopoApp.ts` 缺少 IPC `try/catch` 兜底的问题。
- **本地 Token 加密与服务端认证加固**：
  - 新增 `apps/desktop/src/main/db/secret-codec.ts`（及 `secret-codec.test.ts`），桌面主进程使用 Electron `safeStorage` 对 `kv_state.auth_session.accessToken` 加密落盘并兼容历史明文记录。
  - `apps/server/src/auth/crypto.ts`（及 `crypto.test.ts`）显式校验 JWT header `alg === 'HS256'`；新增 `apps/server/src/auth/rate-limit.ts`（及 `rate-limit.test.ts`）对 `/v1/auth/login` 与 `/v1/auth/register` 增加速率限制并在 `server.integration.test.ts` 验证。
- **领域上提与服务端 CORS（P2 前置）**：
  - 将 `CoreSyncEngine` 及同步端口契约（`packages/core/src/sync-engine.ts`、`sync-ports.ts`、`sync-engine.test.ts`）上提至 `packages/core`，`apps/desktop/src/main/sync/sync-engine.ts` 收敛为桌面适配壳。
  - `apps/server` 新增可配置 CORS 中间件（`apps/server/src/cors.ts`、`cors.test.ts`）与 `CORS_ALLOWED_ORIGINS` 环境变量（`apps/server/src/env.ts`、`http.ts`、`index.ts`），支持浏览器扩展与本地开发调试并保留 `X-Trace-Id`。
- **视频笔记前置与本地存储/搜索升级（P2）**：
  - `clipopo-blob://` 协议通过 `apps/desktop/src/main/storage/blob-protocol-handler.ts`（及单测）支持 HTTP `Range` (`206 Partial Content`) 与 `HEAD` 流式读取，大视频拖拽播放不再全量加载进内存。
  - `CoreSyncEngine` 默认跳过大于 25MB（`DEFAULT_MAX_CLOUD_BLOB_BYTES`）的本地大视频 Blob 上传，保留笔记正文与小图跨端同步。
  - 新增跨全账号引用检查的本地安全 Blob GC（`apps/desktop/src/main/storage/blob-gc.ts`、`blob-gc.test.ts`），支持启动低频延迟清理（24h 宽限期）与设置页手动「立即清理」。
  - `apps/desktop/src/main/db/migrations.ts` 升级至 `v3` 并建立 `documents_fts`（`trigram`）外部内容表与同步触发器，`local-store-search.ts` 提供 `DesktopDocSummaryDto` 轻量列表与混合检索（3+ 字符走 FTS5，1–2 字符回退 `LIKE`），渲染层改为按需 `getDoc`。
- **服务端强制 PostgreSQL 持久化与独立测试库迁移（`refactor:` / `fix:`）**：
  - 删除 `apps/server/src/repositories/memory-repositories.ts` 内存回退实现，服务端在全部环境强制要求 `DATABASE_URL` 并通过 `apps/server/src/env.ts`（`loadDotEnvFiles`）与 `drizzle.config.js` 自动加载 `.env`。
  - 新增 `apps/server/src/test/global-setup.ts`、`test-db.ts` 与 `vitest.config.mjs`，在独立测试库 `clipopo_test`（`TEST_DATABASE_URL`）自动同步 Drizzle schema 并在每条用例前 `TRUNCATE` 隔离状态；`test-db.ts` 在调用 `drizzle-kit/api` `pushSchema` 前重置 `public` schema，规避 `drizzle-kit@0.31.11` 对已存在复合主键表内省时的 `$1/$2` 参数透传缺陷。
  - 更新 `.env.example`、`turbo.json`（透传 `TEST_DATABASE_URL`）及 `.github/workflows/ci.yml`（为 Linux CI 接入 `postgres:16-alpine` 服务容器）。
- **异常抛出统一与桌面 MIME 映射收敛（`refactor:`）**：
  - `packages/shared/src/errors.ts` 新增 `AppException`、`toAppException` 与 `throwAppError`（及 `index.test.ts` 单测），全面替换 `packages/core`、`apps/server` 与 `apps/desktop` 中的 26 处 `throw Object.assign(new Error(...), ...)` 及 `SyncAppError`。
  - 抽取 `apps/desktop/src/main/storage/mime.ts`（及 `mime.test.ts`）统一管理图片/音视频/PDF 扩展名与 MIME 双向映射，合并 `cas-blob-store.ts` 与 `md-mirror.ts` 重复映射逻辑，并修复 `md-mirror.ts` 中 `escapeYaml` 的反斜杠转义（补齐 `.mp4` 镜像单测）。

### 受影响模块矩阵

| 模块                   | 变更状态 | 主要改动                                                                                                        |
| :--------------------- | :------- | :-------------------------------------------------------------------------------------------------------------- |
| `packages/shared`      | 契约扩展 | 新增 `AppException`、`toAppException`、`throwAppError`                                                          |
| `packages/clip-engine` | 无变更   | -                                                                                                               |
| `packages/core`        | 领域重构 | `CoreSyncEngine`、`sync-ports.ts`、`>25MB` 跳过策略，以及切换至 `AppException`                                  |
| `apps/desktop`         | 重点升级 | CAS/SSRF/Hash/`safeStorage`/Range/GC/FTS5，抽离 `storage/mime.ts` 与替换 IPC 处 `AppException`                  |
| `apps/server`          | 加固重构 | 认证限流、CORS、强制 PG、真实 PG 集成测试（`test-db.ts`），路由/中间件统一使用 `throwAppError`/`toAppException` |
| `docs · infra`         | 文档同步 | 同步 `AGENTS.md`、`docs/spec.md`、`docs/flows/multi-device-sync.mmd`，归档 Stage 5 与 CI PG 服务配置            |

### 关键决策与踩坑

- **V1 视频本地优先边界**：`clipopo-blob://` 协议已通过 `Range`（`206`）支持大视频流式播放，`CoreSyncEngine` 对 `> 25MB` 大视频自动跳过上传以保正文/缩略图跨端同步，S3/R2 分片直传与云端 GC 留待视频云同步阶段接入。
- **SQLite FTS5 `trigram` 与短词回退**：`tokenize='trigram'` 对 1–2 个中文字符查询返回空集，`local-store-search.ts` 自动对含 `< 3` 字符词条的检索回退至参数化 `LIKE`，同时触发器透传原始 `source_url` 以保证与 `rebuild` 一致。
- **`drizzle-kit` 复合主键内省陷阱**：`drizzle-kit@0.31.11` `pushSchema` 的 `sql.raw(query)` 不透传 `$1/$2` 参数，重跑时会因 `documents(user_id, id)` 复合主键内省崩溃，测试环境已通过前置重建 `public` schema 保证幂等。

### 遗留债 / 下一步

- 视频笔记业务功能开发（文件导入/录屏播放 UI、`ffmpeg` 音画与字幕提取、时间戳笔记交互）。
- 未来开启视频云同步前再补 S3/R2 预签名分片直传及服务端孤立 Blob GC。
- 生产认证演进（Refresh Token / 会话吊销 / 需要多实例水平扩展时再切 Redis 限流与 `jose`）。

### 关联提交

- `4398162` (`2026-12-10`) `fix: harden CAS storage, clip security, sync integrity, token encryption, and auth rate limiting`
- `40725cf` (`2026-12-10`) `refactor: extract CoreSyncEngine into core and add configurable server CORS`
- `69ec4f1` (`2026-12-10`) `feat: add blob range streaming, large-blob sync skip, local blob GC, and FTS5 search`
- `599d1a5` (`2026-12-10`) `refactor(server): require PostgreSQL, remove memory repos, and run tests on clipopo_test`
- `2cbf094` (`2026-12-10`) `fix(server): reset test schema before drizzle pushSchema`
- `f928165` (`2026-12-10`) `refactor: unify AppException across monorepo and consolidate desktop MIME map`

---

## Stage 4: P0 同步状态机、SQLite 迁移与多账号隔离修复 (2026-12-10)

### 目标与背景

- Stage 3 跑通 MVP 业务闭环后，对同步状态机与本地持久化做了系统性边界排查，集中修复多账号本地隔离、SQLite 表结构演进、并发编辑/推送竞态以及云端撤回死锁等 P0 正确性缺陷。
- 同步消除 ESLint 配置中的已弃用 API 告警，确保静态检查零警告。

### 关键变更

- **桌面端 SQLite 迁移与多账号隔离**：
  - 新增基于 `PRAGMA user_version` 的版本化迁移模块（`apps/desktop/src/main/db/migrations.ts`）。
  - 为本地文档表引入 `owner_user_id` 列实现多账号本地数据隔离，并在 `ipc-docs.ts` / `ipc-sync.ts` / `md-mirror.ts` 中对齐用户上下文。
- **同步状态机并发与策略修复**：
  - 引入 `local_rev` 乐观守卫，防止同步推送期间本地继续编辑导致的更新丢失（lost update）。
  - 拆分策略对账逻辑（`local-store-policy.ts`），修复 `inherit` 同步策略重算，并通过 `blob-refs.ts` 自动重算文档的 `assetHashes`。
  - 实现幂等 `revokeDoc`，确保文档从 `cloud_sync` 撤回为 `local_only` 时，即使云端版本已变更也不会永久卡死。
- **服务端数据隔离与测试补强**：
  - 在 `apps/server/src/db/schema.ts` 将 `documents` 主键升级为 `(userId, id)` 复合主键，并同步更新 `memory-repositories.ts` 与 `pg-document-repository.ts`。
  - 在 `local-store.test.ts`、`sync-engine.test.ts` 与 `server.integration.test.ts` 补齐对应回归测试。
- **工程与规范清理**：
  - 在 `.gitignore` 忽略服务端本地数据目录 `apps/server/data/`。
  - 在 `eslint.config.mjs` 将已弃用的 `tseslint.config` 替换为 ESLint 原生 `defineConfig`。

### 受影响模块矩阵

| 模块                   | 变更状态 | 主要改动                                                                                                                  |
| :--------------------- | :------- | :------------------------------------------------------------------------------------------------------------------------ |
| `packages/shared`      | 无变更   | 沿用 Stage 3 同步与文档契约                                                                                               |
| `packages/clip-engine` | 无变更   | -                                                                                                                         |
| `packages/core`        | 无变更   | -                                                                                                                         |
| `apps/desktop`         | 重点加固 | `migrations.ts` 版本化迁移、`owner_user_id` 隔离、`local_rev` 并发守卫、`local-store-policy.ts`、`blob-refs.ts`、幂等撤回 |
| `apps/server`          | 数据修复 | `documents` 表 `(userId, id)` 复合主键、内存/PG 仓储隔离修复、集成测试                                                    |
| `docs · infra`         | 规范清理 | `.gitignore` 忽略 `apps/server/data/`、`eslint.config.mjs` 升级至 `defineConfig`                                          |

### 关键决策与踩坑

- **撤回死锁根因（Vulnerability C）**：此前文档切换为 `local_only` 并标记 `pending_cloud_revoke` 时若严格校验云端版本号，遇多端修改会导致撤回永远重试失败；改为幂等 `revokeDoc`（目标版本不存在或已落后时按期望状态收敛）后解除死锁。
- **多账号主键冲突**：服务端原先仅以 `id` 作为 `documents` 主键，不同账号若生成或导入同 ID 文档会互相冲突；改为 `(userId, id)` 复合主键，与桌面端 `owner_user_id` 对齐。
- 同步流程契约详见 [multi-device-sync.mmd](./flows/multi-device-sync.mmd)。

### 遗留债 / 下一步

- 若存在已部署的 PostgreSQL 历史库，需补充生成并执行 `(userId, id)` 复合主键的正式 Drizzle 数据库迁移。
- 对 `apps/server` 做一轮完整的人工架构审查与生产加固（Token 生命周期、限流、多实例水平扩展就绪度）。
- 在单独的 `docs:` / `chore:` 任务中同步更新 `AGENTS.md` 的 Workspace Map（移除 `apps/server` 仍写为 Day 0 占位符的旧描述，并补充 `packages/clip-engine`）。
- 后续待补能力：孤立 CAS Blob 垃圾回收（GC）、桌面端 E2E 测试，以及视频/多媒体抓取等 P1/P2 产品能力。

### 关联提交

- `5978212` (`2026-12-10`) `fix: resolve P0 sync state machine, SQLite migrations, and multi-account isolation`
- `341c747` (`2026-12-10`) `chore(lint): replace deprecated tseslint.config with eslint defineConfig`

---

## Stage 3: MVP 业务闭环 — 剪藏引擎、Hono 后端、桌面端存储/同步与三栏 UI (2026-12-09)

### 目标与背景

- 结束纯基建阶段，围绕 [spec.md](./spec.md) 打通文章剪藏、两阶段反防盗链抓图、本地持久化、可选云端同步与单向 Markdown 镜像的完整 MVP 业务闭环。
- 正式替换 `apps/server` 的 Day 0 `node:http` 占位模块，并确立跨端清洗与混合执行器的架构边界。

### 关键变更

- **架构与流程文档对齐**：
  - 对齐 [spec.md](./spec.md)，撰写 [0002-clip-engine-hono-and-sync-architecture.md](./adr/0002-clip-engine-hono-and-sync-architecture.md)。
  - 新增两张业务流程图：[article-clip-two-phase.mmd](./flows/article-clip-two-phase.mmd) 与 [multi-device-sync.mmd](./flows/multi-device-sync.mmd)，并新增 `docker-compose.yml` 提供本地 PostgreSQL 环境。
- **共享清洗引擎与核心契约**：
  - 新增独立包 `packages/clip-engine`（基于 `linkedom` + `@mozilla/readability` + 站点规则注册 + DOM 归一化 + `srcset` 选图 + Markdown 渲染），并通过 `eslint.config.mjs` 限制仅 `apps/server` 与 `apps/desktop/src/main` 可导入。
  - 在 `packages/shared` 补充 `auth.ts`、`clip.ts`、`document.ts` 契约与 `contracts.test.ts`；在 `packages/core/src/ports.ts` 定义 L1 能力端口（`CleanPort`、`CloudBlobStoragePort`、`LlmPort`、`ToolchainResolverPort`、`SyncPort`）。
- **Hono 控制面与多租户后端**：
  - 以 `Hono`（`@hono/node-server`）整体替换 Day 0 `http.ts` / `index.ts` 占位符，引入 Drizzle ORM + PostgreSQL schema 与双仓储实现（Memory / PG）。
  - 实现本地磁盘与 S3 兼容的 `CloudBlobStoragePort`，并打通 `/v1/auth`、`/v1/clean`、`/v1/blobs`、`/v1/sync` 路由及集成测试。
- **桌面端主进程服务与三栏 UI**：
  - 主进程新增 `node:sqlite` `LocalStore`、SHA-256 `CasBlobStore`、自定义 `blob://` 协议、两阶段 `ClipService` / `ElectronCapturer`、纯 HTTP `SyncEngine` / `CloudClient`、单向 `MdMirrorService` 及类型安全的 IPC handlers。
  - 渲染层落地 Notion/Obsidian 风格三栏工作台 UI（`Sidebar`、`DocumentCanvas`、`DocumentPropertiesCard`、`HeaderBar`、`RightOutlinePanel`、`CaptureModal`、`AuthSettingsModal`、`useClipopoApp`）。

### 受影响模块矩阵

| 模块                   | 变更状态   | 主要改动                                                                                               |
| :--------------------- | :--------- | :----------------------------------------------------------------------------------------------------- |
| `packages/shared`      | 契约扩展   | 新增 `auth.ts`、`clip.ts`、`document.ts` 与 `contracts.test.ts`                                        |
| `packages/clip-engine` | 新增模块   | 独立 DOM 清洗与 Markdown 渲染引擎（含内置站点规则与单元测试）                                          |
| `packages/core`        | 端口扩展   | 在 `ports.ts` 新增 `CleanPort`、`CloudBlobStoragePort`、`LlmPort`、`ToolchainResolverPort`、`SyncPort` |
| `apps/desktop`         | 业务成型   | 主进程 SQLite/CAS/Clip/Sync/Mirror 服务、IPC 扩展与三栏 React 工作台 UI                                |
| `apps/server`          | 整包替换   | 由 Day 0 `node:http` 占位符替换为 Hono + Drizzle PG + 本地/S3 Blob + 鉴权/同步路由                     |
| `docs · infra`         | 规范与环境 | 更新 `spec.md`、新增 `ADR-0002`、两张 `.mmd` 流程图、`docker-compose.yml`、ESLint 边界放行规则         |

### 关键决策与踩坑

- **为什么独立出 `packages/clip-engine`**：DOM 清洗（`linkedom` + `Readability`）同时被云端与桌面端本地剪藏复用，但 `packages/core` 严禁引入 DOM/Node 依赖，因此拆成仅依赖 `@clipopo/shared` 的平行引擎包（详见 [ADR-0002](./adr/0002-clip-engine-hono-and-sync-architecture.md)）。
- **两阶段剪藏降带宽**：先清洗 DOM 提取真实留存的 `usedImages[]`，再由客户端带登录态与 Referer 下载防盗链图片入 CAS，避免全量拉取广告/装饰图（详见 [article-clip-two-phase.mmd](./flows/article-clip-two-phase.mmd)）。
- **Scheme A+ 持久化折中**：本地以 SQLite + CAS（`blob://<sha256>`）作为唯一事实源保障多端同步确定性，同时提供单向 `.md` + 相对路径 `assets/` 自动镜像满足本地透明可读性。

### 遗留债 / 下一步

- 本阶段尚未覆盖多账号本地隔离、SQLite 版本迁移、并发编辑推送守卫与幂等撤回边界（已于 Stage 4 集中修复）。
- 服务端代码快速成型后尚待开发者深度审查与压测。

### 关联提交

- `6bd6c57` (`2026-12-09`) `chore: align MVP spec, add clip-engine scaffold, and migrate server to Hono`
- `1d51270` (`2026-12-09`) `feat: add shared contracts, clip-engine, and Hono server with auth, clean, blobs, and sync`
- `78be61a` (`2026-12-09`) `feat(desktop): add SQLite store, CAS blobs, clip capture, HTTP sync, and MD mirror`
- `9c3eda8` (`2026-12-09`) `feat(desktop): add 3-pane Notion/Obsidian UI for clipping, editing, sync, and mirror`

---

## Stage 2: Day 0 架构冻结与契约收口 (2026-12-09)

### 目标与背景

- 在进入业务代码之前，把跨越共享契约与桌面端专有 IPC 的耦合点拆干净，防止后期模块扩张时发生边界漂移与类型重复定义。
- 形成正式的 Day 0 架构冻结文档与占位符替换约束。

### 关键变更

- **IPC 契约收口与强校验**：
  - 要求所有 IPC handler 显式提供 Zod 输入 schema，并在 `ipc-wrapper.ts` 中落地统一校验及单元测试（`ipc-wrapper.test.ts`）。
  - 去重 preload 与 renderer 之间的 `ClipopoBridge` 类型定义；补充 `.vscode/settings.json` 与 `.vscode/extensions.json`。
- **共享信封泛化与桌面端 IPC 剥离**：
  - 将原 `packages/shared/src/ipc.ts` 中的 `IpcResult` 泛化为跨平台通用的 `ResultEnvelope`（`errors.ts`），新增 `packages/shared/src/health.ts`。
  - 将 Electron 专有的 IPC 通道与契约迁至 `apps/desktop/src/shared/ipc.ts`，配套新增 `apps/desktop/tsconfig.shared.json` 并收紧 `eslint.config.mjs` 边界规则。
- **架构冻结文档化**：
  - 新增 [adr/README.md](./adr/README.md) 与 [0001-day0-boundaries-and-placeholders.md](./adr/0001-day0-boundaries-and-placeholders.md)，固化四层工作区边界与 `PLACEHOLDER` 整包替换触发规则，同步更新 `AGENTS.md` 与 `docs/tasks/TEMPLATE.md`。

### 受影响模块矩阵

| 模块                   | 变更状态 | 主要改动                                                                                             |
| :--------------------- | :------- | :--------------------------------------------------------------------------------------------------- |
| `packages/shared`      | 契约纯化 | 删除桌面专有 `ipc.ts`，泛化 `ResultEnvelope`，新增 `health.ts`                                       |
| `packages/clip-engine` | 尚未创建 | -                                                                                                    |
| `packages/core`        | 无变更   | -                                                                                                    |
| `apps/desktop`         | 结构收口 | 迁移契约至 `src/shared/ipc.ts`、强制 IPC Zod 入参校验、去重 Bridge 类型、新增 `tsconfig.shared.json` |
| `apps/server`          | 轻微适配 | 对齐泛化后的 `ResultEnvelope` 与健康检查契约                                                         |
| `docs · infra`         | 架构冻结 | 新增 `ADR-0001` 与 `docs/adr/README.md`、更新 `AGENTS.md`、模板与 VS Code 配置                       |

### 关键决策与踩坑

- **TS6307 复合工程引用坑**：将 `apps/desktop/src/shared/ipc.ts` 独立出来后，必须在 `tsconfig.node.json` 与 `tsconfig.web.json` 中同时覆盖 `src/shared/**/*.ts`（并与 `tsconfig.shared.json` 协同），否则 TypeScript composite build 会报错 `TS6307`。
- **占位符治理原则**：明确 `PLACEHOLDER` 标记模块一旦触发业务需求须整包替换而非打补丁（详见 [ADR-0001](./adr/0001-day0-boundaries-and-placeholders.md)）。

### 遗留债 / 下一步

- 进入实际 MVP 业务开发：搭建 `clip-engine`、替换 `apps/server` HTTP 占位符并落地桌面端持久化与 UI（已于 Stage 3 完成）。

### 关联提交

- `830bcb6` (`2026-12-09`) `refactor: require IPC input schemas, deduplicate bridge type, and add VS Code settings`
- `45a4214` (`2026-12-09`) `refactor: generalize ResultEnvelope, scope desktop IPC, and freeze Day 0 architecture`

---

## Stage 1: Electron 沙箱 Preload 修复、统一错误契约与崩溃防线 (2026-12-07)

### 目标与背景

- 解决 Electron 开启 `sandbox: true` 后无法加载 ESM preload 脚本的启动报错。
- 铺设全栈统一的错误信封、敏感信息脱敏日志与前后端/主进程崩溃捕获边界，确保问题可追踪且不泄露凭证。

### 关键变更

- **沙箱 Preload 打包修复**：
  - 配置 `apps/desktop/electron.vite.config.ts` 将 preload 产物输出为内联依赖的 CommonJS（`out/preload/index.cjs`，`externalizeDeps: false`）。
  - 在 `apps/desktop/src/main/security.ts` 与 `security.test.ts` 增加对 `.mjs` preload 路径的显式拒绝守卫。
- **统一错误信封、脱敏日志与崩溃边界**：
  - 在 `packages/shared` 新增统一错误码/信封（`errors.ts`）与递归脱敏器（`redact.ts`）；在 `packages/core` 定义 `LoggerPort`。
  - 桌面端落地主进程结构化日志（`logger.ts`）、IPC 异常包装（`ipc-wrapper.ts`）、React `ErrorBoundary.tsx` 与全局错误上报 `useGlobalErrorReporter.ts`。
  - 服务端占位框架补充基础请求日志与 `x-trace-id` 透传（`http.ts`、`logger.ts`）。
- **实战安全性与可观测性加固**：
  - 放宽 `Error.stack` 截断上限（高于普通字符串 500 字符限制），避免 Windows 长路径吞掉业务调用栈帧。
  - 渲染进程上报增加 `.catch` 兜底与速率限制节流（`reportClientError.ts`），杜绝 IPC 异常时触发 `unhandledrejection` 死循环。
  - 将主进程崩溃监听注册提前至 `app.whenReady()` 之前，并为 `loadURL` / `loadFile` 显式补充错误日志；服务端对 `x-trace-id` 增加 `^[A-Za-z0-9._-]+$` 字符集校验。

### 受影响模块矩阵

| 模块                   | 变更状态   | 主要改动                                                                                            |
| :--------------------- | :--------- | :-------------------------------------------------------------------------------------------------- |
| `packages/shared`      | 能力新增   | 统一错误信封 `errors.ts`、递归脱敏 `redact.ts`（含栈长度分级截断）与单元测试                        |
| `packages/clip-engine` | 尚未创建   | -                                                                                                   |
| `packages/core`        | 端口新增   | 在 `ports.ts` 新增 `LoggerPort`                                                                     |
| `apps/desktop`         | 修复与加固 | CommonJS preload 打包、`security.ts` 守卫、`logger.ts`、`ipc-wrapper.ts`、`ErrorBoundary`、上报节流 |
| `apps/server`          | 可观测性   | `http.ts` / `logger.ts` 错误处理与 `x-trace-id` 严格字符集校验                                      |
| `docs · infra`         | 无变更     | -                                                                                                   |

### 关键决策与踩坑

- **Electron 沙箱对 ESM Preload 的限制**：`sandbox: true` 环境下 Electron preload 无法直接加载 `.mjs` ESM 模块；改为构建单一 `.cjs` 产物并在 `security.ts` 单元测试锁定该不变量。
- **异常上报防死循环**：前端全局错误监听器上报本身也是异步 IPC 调用，必须自带 `.catch` 吞掉上报链路异常并做单分钟频控，否则在通道断开时会导致无限递归上报。

### 遗留债 / 下一步

- 此时错误信封仍命名/耦合在 `ipc.ts` 中，且 IPC 尚未强制 Zod 入参校验（已于 Stage 2 收口）。

### 关联提交

- `9cfc8fd` (`2026-12-07`) `fix(desktop): emit CommonJS preload bundle for sandboxed Electron window`
- `cec79fb` (`2026-12-07`) `feat: add unified error envelope, redacting logger, and crash boundaries`
- `ea7494d` (`2026-12-07`) `fix: harden stack truncation, client error throttling, main startup handlers, and trace-id validation`

---

## Stage 0: Day 0 纯工程基建与外部 Agent 协作规范 (2026-12-07)

### 目标与背景

- 在明确产品功能细节前，先建立可运行的本地优先 + 可选云同步全栈 TypeScript Monorepo 骨架，用强工具链护栏防止后续快速迭代（包括多 AI 协作）把架构写乱。
- 建立面向外部平台/Agent 的标准化任务交接模板，降低协作沟通成本与额度损耗。

### 关键变更

- **全栈 TypeScript Monorepo 与四层边界护栏**：
  - 搭建 `pnpm` workspace + `Turborepo` 工程：`packages/shared`、`packages/core`、`apps/desktop`（Electron + Vite + React + TS）、`apps/server`（Day 0 最小 HTTP 占位）。
  - 配置严格 `tsconfig.base.json`、ESLint Flat Config（`eslint-plugin-boundaries` 跨层隔离 + 单文件 350 非空行上限 + 禁止零散直读 `process.env`）、Prettier、Vitest。
  - 配置 Git hooks（Husky `pre-commit` / `pre-push` + `lint-staged` + `scripts/pre-commit-guard.mjs`）、GitHub Actions CI（`.github/workflows/ci.yml`）与核心约束文档 `AGENTS.md`。
- **渲染层边界收紧与二进制准备**：
  - 收紧 `apps/desktop` 渲染层导入限制（禁止直接导入 `@clipopo/core`、`electron`、`node:*`、`main`），引入 Zod 校验并准备 Electron 二进制构建配置。
- **外部 Agent 协作规范**：
  - 新增 `docs/tasks/TEMPLATE.md` 与 `docs/tasks/README.md`（采用英文 starter prompt），固化 Goal / Non-goals / Allowed files / Acceptance Criteria / Stop Conditions 交接规范。

### 受影响模块矩阵

| 模块                   | 变更状态 | 主要改动                                                                                  |
| :--------------------- | :------- | :---------------------------------------------------------------------------------------- |
| `packages/shared`      | 初始骨架 | 搭建 `blob.ts`、`errors.ts`、`ipc.ts`、`sync.ts` 基础契约与测试                           |
| `packages/clip-engine` | 尚未创建 | -                                                                                         |
| `packages/core`        | 初始骨架 | 搭建纯 TS 领域入口与 `ports.ts`（`BlobPort` 等端口骨架）                                  |
| `apps/desktop`         | 初始骨架 | Electron + Vite + React + TS 三进程目录与基础安全配置                                     |
| `apps/server`          | 初始占位 | 最小 `node:http` 健康检查占位服务与 `env.ts`                                              |
| `docs · infra`         | 全面落地 | `eslint.config.mjs`、`turbo.json`、Husky、CI、`AGENTS.md`、`docs/spec.md`、`docs/tasks/*` |

### 关键决策与踩坑

- **工具链版本兼容锁**：`lint-staged@17.x` 要求 Node `>= 22.22.1`（当前环境 `v22.17.1`），锁定 `lint-staged@^16.4.0`；`typescript@7.x` 与 `typescript-eslint@8.x` 不兼容，锁定 `typescript@^5.9.3`。
- **`eslint-plugin-boundaries` v7 适配**：将已弃用的 `mode: 'full'` 替换为 `partialMatch: false`，确保包级/目录级路径边界规则生效。

### 遗留债 / 下一步

- 解决 Electron 沙箱模式下 preload 加载报错，并补充统一错误处理与日志脱敏体系（已于 Stage 1 完成）。

### 关联提交

- `0b60402` (`2026-12-07`) `chore: bootstrap day 0 pure engineering guardrails`
- `c343b58` (`2026-12-07`) `chore: tighten renderer boundary, add zod validation, and prepare electron binary`
- `a205375` (`2026-12-07`) `docs: add task handoff template for external agent execution`
- `3078045` (`2026-12-07`) `docs: use English starter prompt in task handoff guide`
