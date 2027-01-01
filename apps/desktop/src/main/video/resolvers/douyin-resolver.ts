import { createAppError, err, extractHttpUrlFromInput, ok } from '@clipopo/shared';
import type { VideoSourceResolver } from './types.js';

const DOUYIN_ID_RE = /\/(?:video|note)\/(\d+)/;

export const douyinResolver: VideoSourceResolver = {
  id: 'douyin',
  canHandle: (_url, route) => route.kind === 'video' && route.platform === 'douyin',
  async resolveMetadata(ctx) {
    const targetUrl = extractHttpUrlFromInput(ctx.url) ?? ctx.url.trim();
    if (!ctx.captureViaBrowser) {
      return err(
        createAppError('INTERNAL_ERROR', '抖音解析需要内置浏览器捕获能力', { retryable: false }),
      );
    }
    ctx.onTrace?.('probing', 'douyin_browser', '使用内置浏览器捕获抖音视频流...');
    const capRes = await ctx.captureViaBrowser(targetUrl);
    if (!capRes.ok) {
      return capRes;
    }
    const captured = capRes.value;
    const idMatch = DOUYIN_ID_RE.exec(captured.finalUrl);
    const videoId = idMatch?.[1] ?? (ctx.route.kind === 'video' ? ctx.route.videoId : undefined);
    const hasStream = Boolean(captured.directVideoUrl || captured.manifestUrl || captured.dashPair);
    ctx.onTrace?.(
      'probing',
      hasStream ? 'l2_sniff_hit' : 'l4_metadata_only',
      hasStream ? `捕获成功：${captured.title}` : '未捕获到直链，降级为元数据卡片',
    );
    return ok({
      normalizedUrl: captured.finalUrl,
      platform: 'douyin',
      ...(videoId ? { videoId } : {}),
      title: captured.title,
      durationSec: captured.durationSec,
      ...(captured.thumbnailUrl ? { thumbnailUrl: captured.thumbnailUrl } : {}),
      webpageUrl: captured.finalUrl,
      ...(captured.directVideoUrl ? { directVideoUrl: captured.directVideoUrl } : {}),
      ...(captured.directVideoConfirmedMuxed ? { directVideoConfirmedMuxed: true } : {}),
      ...(captured.fallbackVideoUrls?.length
        ? { fallbackVideoUrls: captured.fallbackVideoUrls }
        : {}),
      ...(captured.directAudioUrl ? { directAudioUrl: captured.directAudioUrl } : {}),
      ...(captured.manifestUrl ? { manifestUrl: captured.manifestUrl } : {}),
      ...(captured.dashPair ? { dashPair: captured.dashPair } : {}),
      ...(captured.subtitles ? { capturedSubtitles: captured.subtitles } : {}),
      captureHeaders: captured.headers,
      ...(!hasStream ? { isMetadataFallbackOnly: true } : {}),
      refererUrl: 'https://www.douyin.com/',
    });
  },
};
