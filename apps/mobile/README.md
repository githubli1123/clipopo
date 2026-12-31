# Clipopo 手机端

Android 手机和 iPad 使用 Expo Development Build。先在仓库根目录运行 `pnpm install --frozen-lockfile` 和 `pnpm --filter @clipopo/shared build`。原生目录由 Expo 生成，不提交。

- iOS 需要 Xcode、模拟器和 CocoaPods。运行 `pnpm --filter @clipopo/mobile ios`。真机需为 `com.clipopo.mobile` 和 `com.clipopo.mobile.share` 配置签名，并为两者启用同一个 App Group `group.com.clipopo.mobile`。
- Android 需要 JDK、Android SDK 以及连接的调试设备或模拟器。运行 `pnpm --filter @clipopo/mobile android`。
- 已安装开发客户端时用 `pnpm --filter @clipopo/mobile start` 启动 Metro。原生依赖变更后需重新编译。
- `pnpm --filter @clipopo/mobile build` 导出两端的 JS 与静态资源。原生编译、签名和真机验收另行执行。

输入 Clipopo 服务端 HTTPS 根地址，不含 `/v1`。开发时 iOS 模拟器可用 `http://127.0.0.1:8788`，Android 模拟器可用 `http://10.0.2.2:8788`。电脑需运行对应的服务端，处理公开网页还需要 CloudRunner。

登录后，点加号粘贴分享文字，勾选链接并提交。在“任务”中打开已完成的剪藏。重复链接可查看原文档，也可确认覆盖并保留上一版。资料库支持搜索、整理和回收站。需要联网读取云端内容，不在手机保存资料库副本。

## 系统分享

在其他应用中分享网址或文本给 Clipopo。单链接会直接返回，多链接可以取消勾选。分享入口只在本机保存链接和提交所需的信息。Android 由 WorkManager 联网后提交，iOS 由后台 URLSession 上传。后台执行的时间由系统安排。

在“任务”页查看当前服务器和账号下的本机记录。失败时先核对云端列表，再重试。长期没有系统回执的记录在约一天后可以手动处理。移除分享记录不会删除云端文档。重新抓取需要明确确认。

分享入口位于 `modules/clipopo-share`，iOS 工程由 `plugins/share.cjs` 配置。修改后重新生成并编译原生工程，Expo Go 不包含该模块。

## 任务通知

在“任务”页点铃铛、确认开启并授予系统权限。剪藏完成、失败或需电脑验证时会收到提醒。通知只包含固定文案、任务 ID 和状态。点开后向服务器查询最新状态。关闭铃铛或退出登录时会取消本机订阅，若取消失败请联网重试。系统撤回权限后，应用下次回到前台会检查并取消订阅。

1. 将应用关联到自己的 Expo 项目，设置 `expo.extra.eas.projectId`。缺少项目配置的安装包会提示无法开启，仍可从任务页查看进度。
2. Android 为对应包名配置 Firebase，将本机的 `google-services.json` 路径填入 `expo.android.googleServicesFile`，在 Expo 项目中配置 FCM v1 发送凭证。
3. iOS 配置主应用及分享扩展签名和上面的 App Group，主应用启用推送权限，为 Expo 项目配置 APNs 凭证。重新生成并编译原生工程。不要把签名密钥或服务账号凭证放入仓库。
4. 服务端要执行数据库迁移（可用 `pnpm --filter @clipopo/server db:migrate`）。新库的初始迁移 `0000_clipopo` 包含任务状态触发器，单独同步表结构无法安装它。如果 Expo 项目启用了增强推送安全，仅在服务端设置 `EXPO_ACCESS_TOKEN`。
5. 在 Android 手机和 iPad 上分别开启通知，切到后台并从其他应用分享。检查完成、失败、需要人工验证三种通知，冷启动及前台点击后应定位本账号任务。再关闭通知、撤销设备或切换账号复测。Expo 受理后约 15 分钟查询回执，受理回执不能证明真机显示。投递结果不确定时不会自动重发，请以任务页为准。
