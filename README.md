# Clipopo 开发与云端部署

**开发版可以连任意可访问的 Clipopo 服务器。** 开发和云端部署分别有自己的启动方式。客户端连接哪里，由登录地址决定。

## 在本机开发

准备 Node.js 24 以上（仓库使用 26）和 pnpm 12.29.0。首次在项目根目录运行 `pnpm install --frozen-lockfile`。

| 要做什么                   | 命令                                                | 需要什么                                                                          |
| -------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------- |
| 在本机试用整套桌面剪藏流程 | `pnpm dev`                                          | 打开 Docker Desktop 或启动带 Compose 的 Docker，抓取网页还要有 Chrome 或 Chromium |
| 停止本次启动的服务         | 在原终端按 `Ctrl+C`，或另开终端运行 `pnpm dev:stop` | 在同一个项目目录执行                                                              |
| 只用桌面开发版连已有服务   | `pnpm dev:desktop`                                  | 知道服务器地址即可                                                                |

### 一键启动和停止

1. 运行 `pnpm dev`。根目录没有 `.env` 时，脚本会从 [开发模板](.env.example) 创建它，并随机生成 JWT 密钥和抓取令牌。已有文件会保留。如配置不全，按模板补齐缺少的设置。
2. 脚本构建依赖，检查并按需启动本机 PostgreSQL，创建或更新开发库 `clipopo_dev`，再启动后端。等 `/ready` 返回数据库就绪、抓取进程写出新的心跳后，脚本打开桌面开发版。
3. 核对登录页地址，默认是 `http://127.0.0.1:8788`。新库第一次使用需要注册。旧库 `clipopo` 及其账号保留在原处，需要的笔记可通过 Markdown 导入。已登录账号会沿用保存的服务器。
4. 保持这个终端运行。退出桌面程序、按 `Ctrl+C` 或运行 `pnpm dev:stop` 都会结束本次启动的服务。原本运行的 PostgreSQL 继续运行，由本次命令启动的容器随之停止。数据库卷、附件、登录信息和另行启动的程序都保留。

若后端端口被占用，脚本会提示并退出。可直接使用已运行的服务，或在根目录 `.env` 同步修改 `CLIPOPO_SERVER_PORT` 和 `CLIP_SERVER_URL` 中的端口。想让桌面默认连到这个后端时，也要更新 `CLIPOPO_SERVER_URL`。数据库默认只监听 `127.0.0.1:5432`。

## 只启动桌面开发版

在根目录 `.env` 设置 `CLIPOPO_SERVER_URL` 后，运行 `pnpm dev:desktop`。首次登录自动带出地址，只需输入账号和密码。要临时切换，也可以在登录页修改「云端服务地址」。使用服务根地址，不加 `/v1`。连接已有服务器时，无需安装 Docker、启动数据库或填写后端密钥。

| 想连接哪里         | 地址示例                                                     |
| ------------------ | ------------------------------------------------------------ |
| 这台电脑上的后端   | `http://127.0.0.1:8788`                                      |
| 局域网里另一台电脑 | `http://192.168.1.20:8788`（受信网络内调试，后端需允许访问） |
| 云端服务           | `https://dev.example.org`（换成自己的域名）                  |

固定登录页的默认值，在项目根目录 `.env` 中添加或修改这一行，再重启开发版。

```dotenv
CLIPOPO_SERVER_URL=https://dev.example.org
```

只想临时换一次，在 macOS 或 Linux 终端运行 `CLIPOPO_SERVER_URL=https://dev.example.org pnpm dev:desktop`。命令行或系统变量优先于 `.env`，都未设置时默认使用本机地址。

**已登录的账号仍使用原来的服务器。** 更换时在账号设置中点「切换其他账号」或「退出登录」，核对地址后登录。连到正式服务器时，编辑、删除和同步都会影响真实账号。测试建议使用独立的账号或开发服务器。

- 开发版首次使用 `Clipopo Workspace-dev` 时需重新登录。安装版使用 `Clipopo Workspace`，首次登录预填 `https://clipopo.gulpwarm.cn`，可以修改，不加载项目 `.env`。两个目录各自保存账号、缓存和浏览器会话。
- 同时开第二个测试客户端时，在另一个终端运行 `pnpm dev:desktop:instance reader-a https://dev.example.org`，它使用 `Clipopo Workspace-reader-a`。名字只区分目录，省略地址就沿用开发版默认值。原来叫 `local`、`cloud` 的目录仍可用相同名字打开。
- 手机端直接在登录页填写服务地址，详见[手机端说明](apps/mobile/README.md)。

## 两套配置怎么选

程序读取实际配置文件。`*.example` 用于首次创建配置和查阅选项，修改模板不会改变已有配置。不要把真实配置或密钥提交到 Git。

| 用途                   | 模板                                   | 实际文件                                                             |
| ---------------------- | -------------------------------------- | -------------------------------------------------------------------- |
| 开发                   | [开发模板](.env.example)               | 根目录 `.env`。只运行桌面版时可省略                                  |
| 开发后端的可选私有设置 | [服务端模板](apps/server/.env.example) | `apps/server/.env`。使用百炼、对象存储、推送凭证或桌面更新时按需配置 |
| 云端部署               | [部署模板](deploy/prod.env.example)    | 服务器项目根目录 `.env.prod`，由 Docker Compose 载入                 |

桌面打包使用生产配置。在打包机根目录的 `.env.prod` 里只需配置 `CLIPOPO_SERVER_URL`（登录）和 `CLIPOPO_UPDATE_SERVER_URL`（更新）。两项未设置时各自默认 `https://clipopo.gulpwarm.cn`。不要把服务器的私有配置复制到打包机。打包后修改配置需要重新打包，使用者无需配置环境文件。

`pnpm package:desktop` 为本机平台打包。安装时只看 `apps/desktop/dist/installers/`，自动更新用的 ZIP 放在 `apps/desktop/dist/updates/`。Mac 使用 DMG，Windows 使用 NSIS 安装向导，可从系统设置卸载。构建依赖和安装步骤见[桌面打包说明](docs/desktop-packaging.md)。

开发后端的读取顺序是系统变量、`apps/server/.env`、根目录 `.env`。抓取进程按相同顺序查找自己的配置，应用目录为 `apps/cloud-runner`。桌面与抓取进程只从文件提取各自支持的字段。不要在启动它们的终端里批量导出服务端密钥。

## 分开运行开发服务

一键启动只管理本机 Docker 中的 `clipopo_dev`。如需单独调试后端，先准备好根目录 `.env` 和独立的开发数据库，核对 `DATABASE_URL` 与附件目录。如果用全新本机数据卷，可先运行 `docker compose up -d --wait postgres`。已有数据卷不会自动建新库，可先用一次 `pnpm dev` 初始化，停止后用 `docker compose up -d --wait postgres` 确保数据库在运行。

```bash
pnpm build
pnpm --filter @clipopo/server db:migrate
pnpm dev:server
```

在另一个终端运行 `curl -fsS http://127.0.0.1:8788/ready` 检查后端和数据库。需要抓取公开网页时，再运行 `pnpm dev:runner`。可另开终端运行 `pnpm dev:desktop`。这些命令各自在自己的终端按 `Ctrl+C` 停止。

- `CLIPOPO_SERVER_URL` 是桌面登录地址。`CLIP_SERVER_URL` 是抓取进程接任务的地址，只在需要它改连其他后端时修改，并与该后端配置相同的 `CLIP_RUNNER_TOKEN`。
- `CLIPOPO_SERVER_HOST` 和 `CLIPOPO_SERVER_PORT` 决定开发后端监听哪里。默认只允许本机访问。示例密码仅供本机调试。对外提供服务前请更换密钥，限制注册和访问范围，使用 HTTPS。
- `BLOB_STORAGE_DRIVER=local` 表示附件存到运行后端的机器上。开发默认使用 `apps/server/data/blobs/`，无需配置 COS。桌面连云端时使用该服务器的存储设置。云端也可以用 `local`，文件保存在 Docker 卷中。若开发环境也使用对象存储，请用独立的开发桶和权限。
- 运行 `pnpm check` 会使用独立测试库并清理测试数据。确认 `TEST_DATABASE_URL` 只指向测试库，默认库名为 `clipopo_test`。

## 云端部署

按[云服务器部署指南](docs/deploy-vps.md)设置 `.env.prod`。新部署模板使用项目名 `clipopo-fresh`，宿主机端口 `8789`，默认关闭注册。首次注册前按指南设置邀请码、开启注册。已有部署切勿覆盖配置、改项目名或复用旧版数据卷。

## 临时文件放在哪里

根目录 `tmp/` 由 Git 和 Docker 忽略。停止相关进程后，可以按任务清理不再需要的文件。

| 目录                   | 内容                                           |
| ---------------------- | ---------------------------------------------- |
| `tmp/dev/`             | 一键启动和停止使用的本机通信文件，运行时请保留 |
| `tmp/manual/`          | 自己临时放的文件                               |
| `tmp/checks/<任务名>/` | 验证脚本、截图、日志                           |
| `tmp/tests/`           | 桌面、后端、抓取服务测试过程中创建的临时文件   |
| `tmp/desktop/`         | 桌面打包和启动检查的中间文件，结束后自动清理   |
| `tmp/cloud-runner/`    | 开发抓取任务临时文件、失败记录和心跳           |

请把备份、密钥和需要长期保存的数据放在临时目录之外。`backups/`、`apps/server/data/`、`apps/desktop/dist/`、打包缓存 `apps/desktop/.cache/`、Docker 数据卷和桌面用户目录各自保留。部署容器继续使用独立内存盘处理抓取临时文件。
