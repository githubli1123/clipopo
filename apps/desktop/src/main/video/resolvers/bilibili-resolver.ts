import { normalizeBilibiliVideoUrl, ok } from '@clipopo/shared';
import { fetchBilibiliSubtitles } from '../bilibili-subtitles.js';
import type { VideoSourceResolver } from './types.js';

const BILIBILI_REFERER = 'https://www.bilibili.com/';

export const bilibiliResolver: VideoSourceResolver = {
  id: 'bilibili',
  canHandle: (_url, route) => route.kind === 'video' && route.platform === 'bilibili',
  async resolveMetadata(ctx) {
    const normalizedUrl = normalizeBilibiliVideoUrl(ctx.url);
    ctx.onTrace?.('probing', 'bilibili', '使用 B 站解析器拉取元数据...');
    const metaRes = await ctx.ytDlp.dumpMetadata(normalizedUrl, {
      ...ctx.ytDlpOpts,
      refererUrl: ctx.ytDlpOpts.refererUrl ?? BILIBILI_REFERER,
    });
    if (!metaRes.ok) {
      return metaRes;
    }
    const meta = metaRes.value;
    const videoId = (ctx.route.kind === 'video' ? ctx.route.videoId : undefined) ?? meta.id;
    ctx.onTrace?.('probing', 'ytdlp_meta', `元数据就绪：${meta.title}`);
    return ok({
      normalizedUrl,
      platform: 'bilibili',
      videoId,
      title: meta.title,
      ...(meta.uploader ? { uploader: meta.uploader } : {}),
      ...(meta.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
      ...(meta.thumbnailUrl ? { thumbnailUrl: meta.thumbnailUrl } : {}),
      ...(meta.filesizeApprox !== undefined ? { filesizeApprox: meta.filesizeApprox } : {}),
      ...(meta.width !== undefined ? { width: meta.width } : {}),
      ...(meta.height !== undefined ? { height: meta.height } : {}),
      ...(meta.webpageUrl ? { webpageUrl: meta.webpageUrl } : {}),
      refererUrl: BILIBILI_REFERER,
    });
  },
  async fetchFastSubtitles(ctx) {
    const targetUrl = normalizeBilibiliVideoUrl(ctx.url);
    const result = await fetchBilibiliSubtitles(
      targetUrl,
      { logger: ctx.logger, getCookieHeader: ctx.getCookieHeader },
      ctx.signal,
    );
    if (result && result.segments.length > 0) {
      ctx.onTrace?.(
        'subtitles',
        'bili_api',
        `命中 B 站字幕（${result.language ?? 'zh'}，${String(result.segments.length)} 段）`,
      );
      return result;
    }
    ctx.onTrace?.('subtitles', 'bili_api_miss', '未命中 B 站直连字幕，继续回退 yt-dlp/ASR');
    return null;
  },
};
