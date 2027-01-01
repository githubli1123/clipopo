# 桌面端开发和内测打包

使用仓库 `.nvmrc` 指定的 Node.js 和根目录 `package.json` 指定的 pnpm 版本。在仓库根目录安装依赖并启动开发版。

```sh
pnpm install --frozen-lockfile
pnpm dev:desktop
```

开发和预览启动前自动准备当前平台的工具。下载失败时仍可启动阅读和编辑。运行 `pnpm tools:desktop` 可以单独准备工具、检查版本，用 FFmpeg 生成一帧视频并用 FFprobe 验证编码。这个命令和打包命令遇到错误都会退出。

在设置的工具链页面检查实际来源。用户指定路径和环境变量覆盖优先，其次是用户目录的 `bin`、内置工具、系统 PATH。手动指定的文件存在但执行失败时，清空该项后重新检测可切回内置工具。字幕、转写和模型总结仍取决于媒体内容、站点访问和用户的服务配置。

## 打包

`pnpm dev:desktop` 读取根目录 `.env` 中的 `CLIPOPO_SERVER_URL`，终端同名变量优先。改完后重启开发版，首次登录自动带出地址。已经登录的账号继续使用它保存的地址。

`pnpm package:desktop` 始终按生产配置打包。打包机只需在根目录 `.env.prod` 提供两项公开地址，省略时各自使用下面的默认值。用 HTTPS 根地址，末尾不带斜杠。安装后无需配置环境文件。

```dotenv
CLIPOPO_SERVER_URL=https://clipopo.gulpwarm.cn
CLIPOPO_UPDATE_SERVER_URL=https://clipopo.gulpwarm.cn
```

**在 Mac 上生成 Windows 安装包**，运行 `pnpm package:desktop win32-x64`。用 NSIS 3 即可，无需 Wine 或虚拟机。把生成的 `Clipopo-windows-x64.exe` 复制到 Windows 电脑上测试安装和卸载。

打包脚本优先使用项目内的 `apps/desktop/.cache/nsis/<Mac 架构>/`，例如 `darwin-arm64`。没有缓存时使用 PATH 里的 `makensis`。只打 Mac 包无需 NSIS。

新 Mac 上若缺少 NSIS，可在项目根目录执行一次以下命令。Homebrew 下载并校验预编译包，解压到项目缓存，无需全局安装或手动配置环境变量。保留这个目录，后续打包直接复用。

```sh
nsis_dir="apps/desktop/.cache/nsis/darwin-$(node -p process.arch)"
brew fetch --force-bottle makensis &&
  mkdir -p "$nsis_dir" &&
  tar -xzf "$(brew --cache makensis)" --strip-components 2 -C "$nsis_dir"
```

如在 Windows 本机构建，安装 [NSIS](https://nsis.sourceforge.io/Download) 后将包含 `makensis.exe` 的目录加入 PATH。

### 其他常用命令

```sh
# 打本机平台的包
pnpm package:desktop

# 用临时数据目录验证本机 ZIP，Mac 同时验证 DMG 安装和启动
pnpm smoke:desktop

# 在 Mac 上一次构建三个目标
pnpm package:desktop darwin-arm64 darwin-x64 win32-x64
```

### 打包后看哪里

| 目录                            | 放什么                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------- |
| `apps/desktop/dist/installers/` | 直接安装的 DMG 和 EXE。单独打某个平台只替换该平台的安装包和更新 ZIP                   |
| `apps/desktop/dist/updates/`    | 更新 ZIP 和本地校验表 `SHA256SUMS.txt`。签名后还有 `latest.json` 和 `latest.json.sig` |
| `apps/desktop/.cache/`          | 可复用的 Electron、媒体工具下载文件和 Mac 上的 NSIS 编译器，保留可省去重复下载        |
| `tmp/desktop/`                  | 解压的应用、磁盘映像源文件和验收资料。每次打包和启动检查结束时清理各自的临时目录      |
| `backups/`                      | 手动归档的历史版本。需要保留上一版时，重新打包前把两个成品目录一起复制到新的备份目录  |

安装包和 ZIP 都生成后，打包脚本才会替换该平台的成品，并重新计算所有现存安装包和更新 ZIP 的 SHA-256。要在 Mac 上核对文件是否完整，在仓库根目录执行下面的命令。

```sh
(cd apps/desktop/dist/updates && shasum -a 256 -c SHA256SUMS.txt)
```

## 安装和卸载

在 `apps/desktop/dist/installers/` 中选择与电脑匹配的安装包。安装或卸载前先完全退出 Clipopo。卸载保留用户资料目录 `Clipopo Workspace`、已导出的文件和服务器上的数据。

| 安装包                    | 适用设备            | 安装                                                                     | 卸载                                        |
| ------------------------- | ------------------- | ------------------------------------------------------------------------ | ------------------------------------------- |
| `Clipopo-mac-arm64.dmg`   | Apple 芯片 Mac      | 打开 DMG，将 Clipopo 拖进 Applications，推出磁盘映像，从「应用程序」启动 | 把「应用程序」中的 Clipopo 移到废纸篓       |
| `Clipopo-mac-x64.dmg`     | Intel Mac           | 同上                                                                     | 同上                                        |
| `Clipopo-windows-x64.exe` | Windows 10 / 11 x64 | 运行向导，按需勾选桌面快捷方式，从开始菜单启动                           | 在「设置 → 应用」找到 Clipopo，选择「卸载」 |

Windows 只为当前用户安装，无需管理员权限。程序在 `%LOCALAPPDATA%\Programs\Clipopo\app`，卸载器在上一级目录，ZIP 自动更新只替换程序目录。可以重新运行安装向导覆盖安装。安装和卸载程序均支持静默参数 `/S`。

Mac 使用临时签名，尚无 Developer ID 签名及公证。Windows 尚无 Authenticode 签名。系统可能提示无法验证开发者。对外分发前还要检查第三方分发许可。每个目标另有一份 `Clipopo-<平台>-<架构>.zip`，供现有桌面更新流程使用。

## 构建工具

Mac 安装包需要在已安装命令行开发工具的 macOS 上构建。Windows 安装包可在 Windows 或 macOS 上构建。

脚本使用系统的 `curl` 和支持 ZIP 的 `tar`。首次准备需要访问 GitHub Releases。开发用可执行文件放在 `apps/desktop/resources/bin/<目标>`，下载缓存放在 `apps/desktop/.cache`。已准备好依赖、工具和对应 Electron 压缩包时可以离线重复打包。也可将缓存复制到另一台开发机，脚本会重新核验。上述目录均不进入 Git。

工具清单和 SHA-256 位于 [tools.lock.json](../apps/desktop/scripts/tools.lock.json)。更新工具时核对上游发布的下载校验值，重新计算解压后文件的校验值，在三个目标上执行验证。Electron 压缩包使用已安装 Electron 依赖提供的校验值。打包只复制编译产物和目标平台指定的工具，工具放在 ASAR 外，旁边附带来源清单。

- [FFmpeg 和 FFprobe 的二进制构建](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1) 用于本地媒体探测、抽帧、转码和音轨提取。不同平台的实际版本以工具检测为准。
- [yt-dlp](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12) 用于在线媒体信息、字幕和下载。
- [Deno](https://github.com/denoland/deno/releases/tag/v2.9.10) 为 yt-dlp 提供 JavaScript 运行时。

## 验收

交叉构建会校验包内工具的 SHA-256。原生构建还会执行四个版本命令和媒体编码探测。`pnpm smoke:desktop` 使用全新临时资料启动本机 ZIP，检查登录页会话和账号列表是否加载。Mac 还会只读挂载 DMG，检查 Applications 快捷方式，复制应用到临时目录，推出映像后校验签名并独立启动。

手动运行 GitHub Actions 的 [Desktop test packages](../.github/workflows/desktop-packages.yml) 可在三个目标平台分别构建、运行桌面测试和启动检查。Windows 运行器还会在干净账号下实际安装、检查快捷方式和卸载信息、覆盖重装、启动、卸载并核对测试资料仍在。首次安装和覆盖重装后，脚本都会将主程序和 `app.asar` 与更新 ZIP 内的文件逐一核对。工作流保存安装包、ZIP 和校验表供下载，不发布 Release。手工验收时还需检查安装向导、系统卸载入口、登录和联网剪藏。

测试机首次打开时，用空白配置检查四项工具是否显示内置且就绪。登录测试账号，导入路径包含空格和中文的短视频并查看预览。新建 Markdown 笔记，在源码视图改动后等自动保存，再切回可视化，退出并重开检查正文。

## 签名与上传到腾讯云 COS

签名和上传脚本默认使用 `apps/desktop/dist/updates/`，也可用 `--dir` 指定存放更新 ZIP 的目录。上传只包含更新 ZIP、清单及其签名。DMG 和 EXE 需另行分发。自动更新按版本判断，发布新内容前先提高桌面版本号，重新构建三个平台并签名。保留旧版本时，将原清单、签名和对应 ZIP 一起归档。

自动更新采用「离线 Ed25519 签名 + 私有腾讯云 COS」（见 [ADR-0009](./adr/0009-desktop-self-update-ed25519-cos.md)）。上传脚本使用腾讯云官方 `coscli`（先上传全部 `Clipopo-*.zip`，最后上传 `latest.json.sig` 与 `latest.json`，并附加 `Cache-Control:no-cache`）。

```sh
# 1. 首次安装官方 coscli 到 ~/.clipopo/bin/coscli
pnpm release:upload --install-coscli

# 2. 配置可写 COS 凭证（任选其一，切勿提交到仓库）
# 方式 A：生成 ~/.cos.yaml
~/.clipopo/bin/coscli config init
# 方式 B：通过环境变量临时传入（支持可选 COS_UPLOAD_SESSION_TOKEN）
# export COS_UPLOAD_SECRET_ID=...
# export COS_UPLOAD_SECRET_KEY=...

# 3. 只发布更新 ZIP 和清单时，可直接签名并上传
pnpm release:upload --sign --notes "版本说明"
```

上传前脚本会自动用 [ed25519.ts](../apps/desktop/src/main/updater/ed25519.ts) 中内置的公钥验证 `latest.json.sig`，并核对每个 `Clipopo-<target>.zip` 的文件大小与 SHA-256。常用可选参数：`--dir`、`--bucket`（默认 `webclip-1381111088`）、`--region`（默认 `ap-shanghai`）、`--prefix`（默认 `releases/`）、`--config`、`--coscli`、`--version`、`--key`。

### 同时上传安装包和签名更新

在本机 Mac 上使用已配置的 `~/.cos.yaml` 和现有签名密钥。先修改 `apps/desktop/package.json` 版本号，再在仓库根目录执行下列命令。每次正式发布使用新版本号，保留上一版清单和签名。只需重传已经签名的同一份产物时，跳过构建和签名两步。

```bash
(
  set -e
  v=$(node -p "require('./apps/desktop/package.json').version")
  pnpm package:desktop darwin-arm64 darwin-x64 win32-x64
  pnpm smoke:desktop
  (cd apps/desktop/dist/updates && shasum -a 256 -c SHA256SUMS.txt)
  pnpm release:upload --sign --notes "请替换为本次更新说明" --dry-run
  for file in apps/desktop/dist/installers/Clipopo-{mac-arm64.dmg,mac-x64.dmg,windows-x64.exe}; do
    "$HOME/.clipopo/bin/coscli" cp "$file" "cos://webclip-1381111088/releases/$v/installers/${file##*/}" \
      -e cos.ap-shanghai.myqcloud.com --bucket-type COS --disable-log --fail-output=false --process-log=false
  done
  pnpm release:upload --bucket webclip-1381111088 --region ap-shanghai --prefix releases/
)
```

`--sign --dry-run` 在本地生成并核验清单和签名。循环把三个手动安装包放到私有的 `releases/<版本>/installers/`。最后一条命令复核本地签名，把三个 ZIP 放到 `releases/<版本>/`，然后依次发布 `releases/latest.json.sig` 和 `releases/latest.json`。客户端通过清单中的 SHA-256 核对 ZIP。手动安装包不在这份清单中。

### 核对线上版本

在生产服务的 `.env.prod` 中配置可读取 `releases/` 的 `COS_SECRET_ID`、`COS_SECRET_KEY`，核对 `COS_BUCKET=webclip-1381111088`、`COS_REGION=ap-shanghai`、`COS_ENDPOINT=https://cos.ap-shanghai.myqcloud.com` 和 `COS_RELEASE_PREFIX=releases/`。附件的 `S3_*` 配置独立生效。签名私钥只留在打包机。修改配置后按[部署指南](deploy-vps.md)重新创建服务容器。

```bash
curl -fsS https://clipopo.gulpwarm.cn/v1/releases/latest | python3 -c 'import json,sys; v=json.load(sys.stdin)["value"]; print(json.loads(v["manifestRaw"])["version"], sorted(v["downloadUrls"]))'
```

服务端最多缓存清单 60 秒。核对输出的版本号和三个平台名，避免转发带有临时下载链接的完整响应。如返回 404，请在服务器的项目目录执行以下命令，检查更新接口是否启用。已启用时再核对桶、前缀和两个清单文件的读取权限。

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml logs --tail=200 server | grep 'desktop release updater endpoint'
```
