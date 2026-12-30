# 云端视频分析与积分

Phase 2.2 提供按步骤调用的服务端接口。桌面和手机可以查看进度、核对积分和中止任务。目前分享视频不会自动调用模型，自动提取素材和生成云端笔记属于 2.3。剪藏网页或归档文章里的视频不触发计费。

## 配置百炼

1. 本地开发时，按 [服务端示例](../apps/server/.env.example) 把设置填入 `apps/server/.env`。根目录的 `.env` 也会被抓取进程读取，密钥只放在服务端。生产部署使用 [生产模板](../deploy/prod.env.example) 和 [VPS 指南](./deploy-vps.md)。
2. 填入 `DASHSCOPE_API_KEY`。将 `AI_FLASH_MODEL` 和 `AI_PRO_MODEL` 分别设为账号开通的、支持文本和图片输入的百炼模型 ID。两档均走兼容模式的 Chat Completions 接口。转写默认用 `AI_ASR_MODEL=paraformer-v2`。默认地址为 `https://dashscope.aliyuncs.com`，只可使用可信的 HTTPS 服务地址。
3. 本地执行 `pnpm --filter @clipopo/server db:migrate` 应用 `0005_ai_credits` 后重启服务。生产 Compose 启动时自动迁移。缺少密钥或某档模型名时，对应的新请求在预留积分前被拒绝。普通剪藏仍可用。

## 默认计费

每个账号首次成功预留时领到一次 **300 分，有效期 30 天**。修改 `CREDIT_TRIAL_GRANT` 和 `CREDIT_TRIAL_DAYS` 只影响之后新建的积分账号。各设备共用余额。积分不足或过期时暂停新的计费步骤，已有内容仍可阅读和导出 Markdown。

| 服务     | 单价                   | 配置项                |
| -------- | ---------------------- | --------------------- |
| Flash    | 每 1,000 个 token 1 分 | `CREDIT_FLASH_PER_1K` |
| Pro      | 每 1,000 个 token 3 分 | `CREDIT_PRO_PER_1K`   |
| 语音转写 | 每 1 MiB 音频 1 分     | `CREDIT_ASR_PER_MIB`  |

每一步单独向上取整，零用量为零分。图文按供应商返回的 `usage.total_tokens` 结算，包含文字、图片和输出。转写按实际上传的音频字节数结算，1 MiB 等于 1,048,576 字节。积分是产品内的计量单位，与供应商的价格表分开管理。

图文预估用指令与正文的 UTF-8 字节数，加 128 个固定开销、每张图 4,096 个 token 和最多 2,048 个输出 token，再按档位折算。开始前预留，成功后退回差额，实扣最多为本步预留。例如 Pro 预留 9 分，实际用了 1,001 个 token，结算 6 分并退回 3 分。

## 调用与核对

使用已登录用户的 Bearer 令牌请求 `POST /v1/clip-jobs/:jobId/ai`，每次只处理本账号独立视频任务中的一个媒体步骤。抓取容器令牌不能发起计费。请求体遵循 [共享定义](../packages/shared/src/ai.ts)。

**图文总结**需要指令和至少一项材料。指令上限 2,000 字符，正文上限 64,000 字符。可通过 `imageHashes` 指定本账号已上传的 JPEG、PNG 或 WebP 图片的 SHA-256，最多 8 张，合计不超过 25 MiB。

```json
{
  "stepName": "ai_summary",
  "mediaId": "m2",
  "modelTier": "flash",
  "instruction": "按演示顺序列出操作步骤",
  "text": "打开设置，选择导出，选定保存目录。"
}
```

**语音转写**要求任务已有对应的 `audio:m2` 检查点，`audioBlobKey` 指向本账号不超过 25 MiB 的音频文件。服务端校验文件大小和哈希后上传到百炼提供的临时存储，查询转写结果并将时间转换为秒。

```json
{ "stepName": "transcript", "mediaId": "m2" }
```

- 成功后在响应的 `value.checkpoint` 读取 `aiSummaryMd` 或 `transcript`。任务回到队列，下一台设备可领取已完成的结果。服务端保存检查点和扣分同时生效。
- 向 `GET /v1/clip-jobs/:jobId` 查询 `value.job.credits`。预估和已消耗是整个任务的累计值，预留仅表示目前占用的额度。相同任务、步骤和媒体只结算一次。重复请求已完成的相同输入直接返回原结果。输入与已完成步骤不同或有步骤正在执行时会返回 409。
- 处理失败或超过 10 分钟会退回本步预留并记录失败原因，可重新请求失败步骤。服务端重启后也会检查并退回超时预留。已失效请求的迟到结果不能覆盖后续结果。
- 中止整个任务使用 `POST /v1/clip-jobs/:jobId/cancel`。中止生效后退回当前预留，保留之前已结算的用量。服务端停止本端请求和轮询，无法保证撤回供应商已接收的材料或停止对方已开始的处理。关闭页面不会代替中止操作。

完整时序见[云端分析和积分流程图](./flows/ai-credits.mmd)。本阶段用模拟供应商响应验证，真实模型权限和返回格式待联调。
