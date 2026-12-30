# Clipopo 云服务器部署指南（Docker Compose + Nginx HTTPS）

本指南面向单台拥有独立域名、Nginx 与 Docker Engine 的 Linux 云服务器，采用同机 **PostgreSQL 18 + 本地 Blob 持久化卷** 方案，后续可通过修改 `.env.prod` 无缝切换至 Cloudflare R2 / S3 / OSS / COS。

---

## 1. 准备工作

确认服务器上已安装：

- `git`
- `docker`（含 `docker compose` v2）
- `nginx`（宿主机已配置或准备配置 HTTPS 证书）

拉取代码：

```bash
git clone <your-repo-url> clipopo
cd clipopo
```

---

## 2. 生成生产环境变量 `.env.prod`

```bash
cp deploy/prod.env.example .env.prod
```

编辑 `.env.prod`，至少替换以下三项：

```bash
# 生成 32 字节随机 JWT 密钥：
openssl rand -hex 32
```

- `POSTGRES_PASSWORD`：强密码（建议仅用字母与数字，避免 URI 特殊字符）
- `JWT_SECRET`：上面生成的 64 位随机十六进制串
- `CLIP_RUNNER_TOKEN`：同样用 `openssl rand -hex 32` 生成，供 `server` 与同机隔离容器 `cloud-runner` 互相鉴权
- `CLOUD_RUNNER_PROXY_URL` / `CLOUD_RUNNER_PROXY_GROUPS_JSON`（可选）：静态住宅 IP 代理地址，仅对数据库 `site_egress_policies` 标记为 `residential_proxy` 的站点生效，未配置时默认直连抓取公开页
- 可选的[云端视频分析和积分设置](./ai-credits.md)使用 `DASHSCOPE_API_KEY`、`AI_FLASH_MODEL` 和 `AI_PRO_MODEL`。只在服务端配置，空值会停用相应调用。
- `REGISTRATION_INVITE_CODE`：推荐设置一个邀请码，防止域名上线后被公网恶意注册
- `DIAGNOSTICS_ADMIN_EMAILS`（可选）：填写你自己的账号邮箱，允许在开发机通过 `pnpm diagnostics:pull` 拉取云端收集的剪藏失败/降级案例（默认受 `DIAGNOSTICS_RETENTION_DAYS=30` / `DIAGNOSTICS_MAX_REPORTS=1000` / `DIAGNOSTICS_MAX_TOTAL_MB=500` 三重磁盘保护，自动 GC 回收）

---

## 3. 启动生产容器栈

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build
```

启动流程说明：

1. `postgres`（`postgres:18-alpine`）位于内部网络 `db_net`（`internal: true`），不暴露 5432 端口给公网，也不与 `cloud-runner` 互通。
2. `server` 在容器内设置 `AUTO_RUN_MIGRATIONS=true`，会在开启 HTTP 端口前自动执行 `apps/server/drizzle/` 下的正式 SQL 迁移。
3. Compose 只向 `cloud-runner` 传入运行环境、服务地址、Runner 令牌和明确列出的抓取设置。数据库、JWT 和供应商凭证留在对应服务。
4. `cloud-runner`（`Dockerfile.cloud-runner`，Playwright Chromium 无头浏览器）仅挂载在 `app_net`，以非 root 用户、独立内存/CPU 上限、`/dev/shm` 与临时目录隔离运行，完成即删临时文件、失败短 TTL 清理。
5. 后端仅绑定宿主机回环地址 `127.0.0.1:8788`。

验证本机探针：

```bash
curl -fsS http://127.0.0.1:8788/health
curl -fsS http://127.0.0.1:8788/ready
```

`/ready` 会实时执行 `SELECT 1` 验证 PostgreSQL 连通性。

---

## 4. 配置宿主机 Nginx 反向代理与 HTTPS

仓库已提供模板 [clipopo.conf.example](../deploy/nginx/clipopo.conf.example)：

1. 复制为 `/etc/nginx/sites-available/clipopo.conf`（或 `/etc/nginx/conf.d/clipopo.conf`），替换其中的域名与证书路径。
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

1. 在本地桌面端「设置 -> 账号与云端」填写 `https://your-domain.example`、邮箱、密码、设备名与 `.env.prod` 中配置的邀请码完成注册。
2. 如果纯个人自用、不再新增账号，可在服务器 `.env.prod` 中设置：
   ```env
   ALLOW_REGISTRATION=false
   ```
   然后平滑重建服务容器使配置生效：
   ```bash
   docker compose --env-file .env.prod -f docker-compose.prod.yml up -d server
   ```

---

## 6. 日常升级与回滚

### 升级版本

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
0 3 * * * cd /path/to/clipopo && ./deploy/scripts/backup.sh >> /var/log/clipopo-backup.log 2>&1
```

### 从备份恢复数据库（示例）

```bash
gunzip -c backups/<TIMESTAMP>/postgres.sql.gz | docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T postgres psql -U clipopo -d clipopo
```
