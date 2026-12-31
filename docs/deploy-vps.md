# Clipopo 云服务器部署指南（Docker Compose + Nginx HTTPS）

**首次切换需要独立新库。** 旧服务仍在使用时，保留原代码目录、域名、数据库、附件卷和备份。不要在旧目录直接执行本文的日常升级命令，不要删除旧卷或将旧 SQL 备份导入新库。需要带走的内容先在旧客户端导出 Markdown，操作见[第 5 节](#5-注册个人账号并收紧公网注册推荐)。

以下用一台已有 Nginx 和 Docker Compose 的 Linux 服务器举例。新项目用 `clipopo-fresh`，对宿主机监听 `127.0.0.1:8789`，与占用 `8788` 的旧服务并行。请替换成你自己的新域名、未使用的项目名和可用端口。数据库和本地附件卷由项目名隔离。若使用 S3、R2 或 COS，必须另选空存储桶。

---

## 1. 准备工作

确认服务器上已安装：

- `git`、`openssl` 和 `python3`（用于检查 Compose 配置）
- `docker`（含 `docker compose` v2）
- `nginx`（宿主机已配置或准备配置 HTTPS 证书）

先确认目标提交已在 GitHub 的目标分支上，再在旧目录旁拉取一份代码。检查现有项目和数据卷，确保新名称未被占用。

```bash
docker compose ls -a
docker volume ls
git clone "你的 Git 仓库地址" clipopo-fresh
cd clipopo-fresh
git log -1 --oneline
```

---

## 2. 生成生产环境变量 `.env.prod`

```bash
cp -n deploy/prod.env.example .env.prod
chmod 600 .env.prod
```

在**新目录**的 `.env.prod` 中核对模板预填的项目名和端口，按需替换。已有部署请保留原项目名，改名会指向另一组数据卷。容器之间继续使用内部端口 `8788`。部署只需这份文件，服务端和抓取容器由 Compose 注入配置，不读取开发用的 `.env`。

```env
COMPOSE_PROJECT_NAME=clipopo-fresh
CLIPOPO_SERVER_PORT=8789
```

分别生成新的数据库密码、JWT 密钥、Runner 令牌和邀请码。前三项在模板中留空，缺少任一项时 Compose 会拒绝启动。不要沿用旧密钥。

```bash
# 生成 32 字节随机 JWT 密钥：
openssl rand -hex 32
```

- `POSTGRES_PASSWORD`：强密码（建议仅用字母与数字，避免 URI 特殊字符）
- `JWT_SECRET`：上面生成的 64 位随机十六进制串
- `CLIP_RUNNER_TOKEN`：同样用 `openssl rand -hex 32` 生成，供 `server` 与同机隔离容器 `cloud-runner` 互相鉴权
- `CLOUD_RUNNER_PROXY_URL` / `CLOUD_RUNNER_PROXY_GROUPS_JSON`（可选）：静态住宅 IP 代理地址，仅对数据库 `site_egress_policies` 标记为 `residential_proxy` 的站点生效，未配置时默认直连抓取公开页
- 可选的[云端视频分析和积分设置](./ai-credits.md)使用 `DASHSCOPE_API_KEY`、`AI_FLASH_MODEL` 和 `AI_PRO_MODEL`。只在服务端配置，空值会停用相应调用。
- 新模板默认关闭注册。首次启动前将 `REGISTRATION_INVITE_CODE` 设为随机值，再把 `ALLOW_REGISTRATION` 改为 `true`。建好账号后按第 5 节关闭注册。
- `DIAGNOSTICS_ADMIN_EMAILS`（可选）：填写你自己的账号邮箱，允许在开发机通过 `pnpm diagnostics:pull` 拉取云端收集的剪藏失败/降级案例（默认受 `DIAGNOSTICS_RETENTION_DAYS=30` / `DIAGNOSTICS_MAX_REPORTS=1000` / `DIAGNOSTICS_MAX_TOTAL_MB=500` 三重磁盘保护，自动 GC 回收）

---

## 3. 启动生产容器栈

先检查解析出的项目名称、数据卷和端口，避免当前终端的环境变量覆盖文件。以下命令只打印必要字段，不输出密钥。

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml config --format json | python3 -c 'import json,sys; c=json.load(sys.stdin); print(c["name"], [v["name"] for v in c["volumes"].values()], c["services"]["server"]["ports"])'
```

本例应看到 `clipopo-fresh`、`clipopo-fresh_clipopo_pgdata`、`clipopo-fresh_clipopo_blobs` 和宿主机 `8789`。只在确定与旧服务分离后启动。

默认使用 Playwright 官方下载源。

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build
docker compose --env-file .env.prod -f docker-compose.prod.yml ps
```

如果 Chromium 下载慢，可以改用下面这组命令。选择可信的镜像地址，末尾不加斜杠。下载源仅对本次构建生效，启动时用 `--no-build` 复用刚构建的镜像。

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml build server
docker compose --env-file .env.prod -f docker-compose.prod.yml build \
  --build-arg PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright cloud-runner
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --no-build --wait
```

启动流程说明：

1. `postgres`（`postgres:18-alpine`）位于内部网络 `db_net`（`internal: true`），不暴露 5432 端口给公网，也不与 `cloud-runner` 互通。
2. `server` 在容器内设置 `AUTO_RUN_MIGRATIONS=true`，启动时先核对迁移记录。空库从 `apps/server/drizzle/0000_clipopo.sql` 建表，已有本系列的库仅追加尚未执行的迁移。遇到旧库或不匹配的历史会拒绝启动，此时检查项目名和目标库，保留原数据。
3. Compose 只向 `cloud-runner` 传入运行环境、服务地址、Runner 令牌和明确列出的抓取设置。数据库、JWT 和供应商凭证留在对应服务。
4. `cloud-runner`（`Dockerfile.cloud-runner`，Playwright Chromium 无头浏览器）仅挂载在 `app_net`，以非 root 用户、独立内存/CPU 上限、`/dev/shm` 与临时目录隔离运行，完成即删临时文件、失败短 TTL 清理。
5. 本例后端仅绑定宿主机回环地址 `127.0.0.1:8789`。

验证本机探针：

```bash
curl -fsS http://127.0.0.1:8789/health
curl -fsS http://127.0.0.1:8789/ready
```

`/ready` 会实时执行 `SELECT 1` 验证 PostgreSQL 连通性。

---

## 4. 配置宿主机 Nginx 反向代理与 HTTPS

仓库已提供模板 [clipopo.conf.example](../deploy/nginx/clipopo.conf.example)：

1. 为新域名单独启用 `clipopo-fresh.conf`，保持旧站配置不变。替换模板中的域名与证书路径，将 **两处** `proxy_pass` 都改为 `http://127.0.0.1:8789`，包括 AI 路径。
2. 确保包含以下关键配置：
   - `client_max_body_size 30m;`（Nginx 默认 `1m` 会拦截 25MB Blob 上传）
   - `proxy_set_header X-Real-IP $remote_addr;`（配合后端 `TRUST_PROXY=true` 用于登录/注册限流）
   - `proxy_request_buffering off;`
   - `/v1/clip-jobs/:jobId/ai` 单步处理上限为 10 分钟，单独设 `proxy_read_timeout 630s`。其他路径沿用 60 秒。
3. 测试并重载 Nginx：

```bash
sudo nginx -t && sudo systemctl reload nginx
```

完成后可通过公网域名验证：

```bash
curl -fsS https://your-domain.example/ready
```

---

## 5. 注册个人账号并收紧公网注册（推荐）

1. 打开新版桌面，选择「注册新账号」，填写新服务地址 `https://your-domain.example`、邮箱、密码、设备名和邀请码。同一邮箱也需要在新库注册。手机如仍登录旧服务，先处理旧账号待分享项目，再退出并用新地址登录。
2. 如果纯个人自用、不再新增账号，可在服务器 `.env.prod` 中设置：
   ```env
   ALLOW_REGISTRATION=false
   ```
   然后平滑重建服务容器使配置生效：
   ```bash
   docker compose --env-file .env.prod -f docker-compose.prod.yml up -d server
   ```

### 按需导入和导出 Markdown

完全从零开始可以跳过这一节。安装版使用独立的 `Clipopo Workspace` 目录，首次启动不会导入旧文档、登录资料、浏览器会话或任务。若从源码启动，准备 Node.js 24 以上和仓库指定的 pnpm，在项目根目录依次运行 `pnpm install --frozen-lockfile`、`pnpm dev:desktop`，在登录页填新服务器地址。开发版默认用 `Clipopo Workspace-dev`，首次需重新登录，详见[开发与部署说明](../README.md)。

1. **先保留原件。** 在旧桌面登录对应账号并同步，导出标准 Markdown 到单独的空目录。旧版的本地私有记录如有独立备份入口，也在旧版完成导出，跳过清空步骤。检查正文和图片能打开，保留原目录及 `assets/`。也可使用 Obsidian 库或解压后的 Notion Markdown 导出目录。
2. **确认目标账号。** 在新版桌面进入「设置 → 同步与镜像 → Markdown 导入与导出」。联机时点「导入文件...」或「导入文件夹...」。有跨目录图片时选择包含文档和图片的共同根目录。先用一小组文档核对标题、正文、标签、目录和图片，再导入余下的文件。每次导入都会新建文档，不会按原 ID 覆盖或去重。
3. **核对结果。** 第四层及更深的分类合并到第三层。空文件及超过 5 MiB 的单篇 Markdown 会被跳过。可导入引用的本地图片（单张不超过 25 MiB），不保证恢复外链、缺失图片、音视频归档、历史版本、回收站、任务、账号或积分。完整备份请使用第 7 节。
4. **给其他软件使用。** 先同步，再点「导出 Markdown...」，选择新的空目录。导出包含本机当前账号缓存的未删除文档，按目录生成带元数据的 `index.md` 和相对路径附件。缺少引用的本地附件时会报错，之前写出的文件可能仍在，补齐后换空目录重试。单向镜像会跟随编辑和删除，不能代替独立备份。

---

## 6. 新安装之后的日常升级

仅在本系列新项目目录下操作。先按第 7 节备份数据并记下当前提交，确认工作区干净，再更新。旧部署继续使用原版本。

```bash
git pull --ff-only
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build
```

`AUTO_RUN_MIGRATIONS=true` 会幂等执行新增 SQL 迁移并完成重启。

### 查看日志

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml logs -f server
```

---

## 7. 定时备份与恢复

### 手动备份

```bash
chmod +x deploy/scripts/backup.sh
./deploy/scripts/backup.sh
```

备份产物会保存在 `./backups/<UTC时间戳>/postgres.sql.gz` 与 `blobs.tar.gz`，默认保留最近 14 天。

### 配置每日凌晨 3 点自动备份（`crontab -e`）

```cron
0 3 * * * cd /path/to/clipopo-fresh && ./deploy/scripts/backup.sh >> /var/log/clipopo-backup.log 2>&1
```

### 在同系列的空库中恢复数据库（示例）

先确认恢复目标是独立项目，仅启动空的 PostgreSQL，避免服务端抢先建表。用与该备份匹配的版本恢复，另行恢复同一时间点的附件卷或对象存储。下方命令只恢复数据库。

```bash
gunzip -c backups/<TIMESTAMP>/postgres.sql.gz | docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T postgres psql -v ON_ERROR_STOP=1 -U clipopo -d clipopo
```
