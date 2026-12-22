import { ok } from '@clipopo/shared';
import type { VideoSourceResolver } from './types.js';

export const genericYtDlpResolver: VideoSourceResolver = {
  id: 'generic-ytdlp',
  canHandle: () => true,
  async resolveMetadata(ctx) {
    ctx.onTrace?.('probing', 'ytdlp', '使用通用 yt-dlp 解析媒体元数据...');
    const metaRes = await ctx.ytDlp.dumpMetadata(ctx.url, ctx.ytDlpOpts);
    if (!metaRes.ok) {
      return metaRes;
    }
    const meta = metaRes.value;
    const platform = ctx.route.kind === 'video' ? ctx.route.platform : 'generic';
    const videoId = (ctx.route.kind === 'video' ? ctx.route.videoId : undefined) ?? meta.id;
    ctx.onTrace?.('probing', 'ytdlp_meta', `元数据就绪：${meta.title}`);
    return ok({
      normalizedUrl: ctx.url,
      platform,
      videoId,
      title: meta.title,
      ...(meta.uploader ? { uploader: meta.uploader } : {}),
      ...(meta.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
      ...(meta.thumbnailUrl ? { thumbnailUrl: meta.thumbnailUrl } : {}),
      ...(meta.filesizeApprox !== undefined ? { filesizeApprox: meta.filesizeApprox } : {}),
      ...(meta.width !== undefined ? { width: meta.width } : {}),
      ...(meta.height !== undefined ? { height: meta.height } : {}),
      ...(meta.webpageUrl ? { webpageUrl: meta.webpageUrl } : {}),
    });
  },
};
