# 桌面端开发和内测打包

使用仓库 `.nvmrc` 指定的 Node.js 和根目录 `package.json` 指定的 pnpm 版本。在仓库根目录安装依赖并启动开发版。

```sh
pnpm install --frozen-lockfile
pnpm dev:desktop
```

开发和预览启动前自动准备当前平台的工具。下载失败时仍可启动阅读和编辑。运行 `pnpm tools:desktop` 可以单独准备工具、检查版本，用 FFmpeg 生成一帧视频并用 FFprobe 验证编码。这个命令和打包命令遇到错误都会退出。

在设置的工具链页面检查实际来源。用户指定路径和环境变量覆盖优先，其次是用户目录的 `bin`、内置工具、系统 PATH。手动指定的文件存在但执行失败时，清空该项后重新检测可切回内置工具。字幕、转写和模型总结仍取决于媒体内容、站点访问和用户的服务配置。

## 打包

```sh
# 打本机平台的包
pnpm package:desktop

# 解压本机包并用临时数据目录验证启动
pnpm smoke:desktop

# 在 Mac 上一次构建三个目标
pnpm package:desktop darwin-arm64 darwin-x64 win32-x64
```

产物在 `apps/desktop/dist/Clipopo-<平台>-<架构>.zip`。将 ZIP 完整解压到可写目录，Mac 打开 Clipopo.app，Windows 运行 Clipopo.exe 并保留旁边的文件。Mac 用本机临时签名，未做开发者签名和公证。Windows 未签名。面向外部发布前需单独处理签名、公证、第三方分发许可和更新流程。

| 目标         | 运行设备       | 构建环境                  |
| ------------ | -------------- | ------------------------- |
| darwin-arm64 | Apple 芯片 Mac | macOS，安装命令行开发工具 |
| darwin-x64   | Intel Mac      | macOS，安装命令行开发工具 |
| win32-x64    | x64 Windows    | Windows 或 macOS          |

脚本使用系统的 `curl` 和支持 ZIP 的 `tar`。首次准备需要访问 GitHub Releases。开发用可执行文件放在 `apps/desktop/resources/bin/<目标>`，下载缓存放在 `apps/desktop/dist/cache`。已准备好依赖、工具和对应 Electron 压缩包时可以离线重复打包。也可将缓存复制到另一台开发机，脚本会重新核验。上述目录均不进入 Git。

工具清单和 SHA-256 位于 [tools.lock.json](../apps/desktop/scripts/tools.lock.json)。更新工具时核对上游发布的下载校验值，重新计算解压后文件的校验值，在三个目标上执行验证。Electron 压缩包使用已安装 Electron 依赖提供的校验值。打包只复制编译产物和目标平台指定的工具，工具放在 ASAR 外，旁边附带来源清单。

- [FFmpeg 和 FFprobe 的二进制构建](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1) 用于本地媒体探测、抽帧、转码和音轨提取。不同平台的实际版本以工具检测为准。
- [yt-dlp](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12) 用于在线媒体信息、字幕和下载。
- [Deno](https://github.com/denoland/deno/releases/tag/v2.9.10) 为 yt-dlp 提供 JavaScript 运行时。

## 验收

交叉构建会校验包内工具的 SHA-256。原生构建还会执行四个版本命令和媒体编码探测。手动运行 GitHub Actions 中的 [Desktop test packages](../.github/workflows/desktop-packages.yml) 可以在三个对应架构的运行器上分别构建并运行桌面端测试，解压后启动应用并检查文档列表、账号列表和设置能否正常加载。该工作流仅按需运行，不发布 Release。

在测试机首次打开时，使用空白配置检查四项工具是否显示内置且就绪。断网后导入路径包含空格和中文的短视频，确认生成本地笔记并能看到预览。新建 Markdown 笔记，在源码视图改动后等自动保存，再切回可视化，退出并重开检查正文。登录自建服务和在线站点剪藏需要另行联网验证。

## 签名与上传到腾讯云 COS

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

# 3. 签名并本地演练校验（不实际上传）
pnpm release:upload --sign --notes "版本说明" --dry-run

# 4. 正式上传（也可先单独跑 pnpm release:manifest --generate）
pnpm release:upload --sign --notes "版本说明"
```

上传前脚本会自动用 [ed25519.ts](../apps/desktop/src/main/updater/ed25519.ts) 中内置的公钥验证 `latest.json.sig`，并核对每个 `Clipopo-<target>.zip` 的文件大小与 SHA-256。常用可选参数：`--dir`、`--bucket`（默认 `webclip-1381111088`）、`--region`（默认 `ap-shanghai`）、`--prefix`（默认 `releases/`）、`--config`、`--coscli`、`--version`、`--key`。
