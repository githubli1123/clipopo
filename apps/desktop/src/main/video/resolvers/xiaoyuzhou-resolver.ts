import { createAppError, err, ok } from '@clipopo/shared';
import type { VideoSourceResolver } from './types.js';

const EPISODE_ID_RE = /xiaoyuzhoufm\.com\/episode\/([0-9a-f]+)/i;
const NEXT_DATA_RE = /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i;
const BUILD_ID_RE = /"buildId"\s*:\s*"([^"]+)"/;
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

interface XiaoyuzhouEpisode {
  readonly title?: unknown;
  readonly duration?: unknown;
  readonly media?: { readonly key?: unknown };
  readonly enclosure?: { readonly url?: unknown };
  readonly image?: { readonly picUrl?: unknown };
  readonly podcast?: { readonly title?: unknown };
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asPositiveNumber(value: unknown): number | undefined {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function extractEpisodeFromPayload(raw: unknown): XiaoyuzhouEpisode | null {
  if (!raw || typeof raw !== 'object') return null;
  const root = raw as {
    readonly props?: { readonly pageProps?: { readonly episode?: XiaoyuzhouEpisode } };
    readonly pageProps?: { readonly episode?: XiaoyuzhouEpisode };
  };
  return root.props?.pageProps?.episode ?? root.pageProps?.episode ?? null;
}

function resolveAudioUrl(ep: XiaoyuzhouEpisode): string | null {
  const enclosureUrl = asString(ep.enclosure?.url);
  if (enclosureUrl && /^https?:\/\//i.test(enclosureUrl)) {
    return enclosureUrl;
  }
  const key = asString(ep.media?.key);
  if (!key) return null;
  return /^https?:\/\//i.test(key) ? key : `https://media.xiaoyuzhoufm.com/${key}`;
}

export const xiaoyuzhouResolver: VideoSourceResolver = {
  id: 'xiaoyuzhou',
  canHandle: (url, route) =>
    (route.kind === 'video' && route.platform === 'xiaoyuzhou') || EPISODE_ID_RE.test(url),
  async resolveMetadata(ctx) {
    const match = EPISODE_ID_RE.exec(ctx.url);
    if (!match?.[1]) {
      return err(createAppError('INVALID_INPUT', '无法解析小宇宙单集 ID', { retryable: false }));
    }
    const episodeId = match[1];
    const fetchImpl = ctx.fetchImpl ?? fetch;
    ctx.onTrace?.('probing', 'xiaoyuzhou', `正在直取小宇宙单集页面（${episodeId}）...`);

    try {
      const pageResp = await fetchImpl(ctx.url, {
        headers: { 'User-Agent': DESKTOP_UA },
        signal: ctx.signal ?? AbortSignal.timeout(20_000),
      });
      if (!pageResp.ok) {
        return err(
          createAppError('INTERNAL_ERROR', `小宇宙页面请求失败 (HTTP ${String(pageResp.status)})`, {
            retryable: pageResp.status >= 500,
          }),
        );
      }
      const html = await pageResp.text();
      let episode: XiaoyuzhouEpisode | null = null;
      const nextMatch = NEXT_DATA_RE.exec(html);
      if (nextMatch?.[1]) {
        try {
          episode = extractEpisodeFromPayload(JSON.parse(nextMatch[1]));
        } catch {
          episode = null;
        }
      }

      if (!episode) {
        const buildMatch = BUILD_ID_RE.exec(html);
        if (buildMatch?.[1]) {
          const dataUrl = `https://www.xiaoyuzhoufm.com/_next/data/${buildMatch[1]}/podcast/${episodeId}.json?id=${episodeId}`;
          const dataResp = await fetchImpl(dataUrl, {
            headers: {
              'User-Agent': DESKTOP_UA,
              Referer: 'https://www.xiaoyuzhoufm.com/',
            },
            signal: ctx.signal ?? AbortSignal.timeout(20_000),
          });
          if (dataResp.ok) {
            episode = extractEpisodeFromPayload(await dataResp.json());
          }
        }
      }

      if (!episode) {
        return err(
          createAppError('INTERNAL_ERROR', '未能从小宇宙页面解析到单集信息（站点可能已改版）', {
            retryable: false,
          }),
        );
      }

      const audioUrl = resolveAudioUrl(episode);
      if (!audioUrl) {
        return err(
          createAppError('INTERNAL_ERROR', '小宇宙单集中未找到音频地址', { retryable: false }),
        );
      }

      const title = asString(episode.title) ?? `小宇宙单集 ${episodeId}`;
      const uploader = asString(episode.podcast?.title);
      const durationSec = asPositiveNumber(episode.duration);
      const thumbnailUrl = asString(episode.image?.picUrl);
      ctx.onTrace?.('probing', 'xiaoyuzhou_next_data', `解析成功：${title}`);

      return ok({
        normalizedUrl: ctx.url,
        platform: 'xiaoyuzhou',
        videoId: episodeId,
        title,
        ...(uploader ? { uploader } : {}),
        ...(durationSec !== undefined ? { durationSec } : {}),
        ...(thumbnailUrl ? { thumbnailUrl } : {}),
        webpageUrl: ctx.url,
        directAudioUrl: audioUrl,
        isAudioOnly: true,
        refererUrl: 'https://www.xiaoyuzhoufm.com/',
      });
    } catch (error: unknown) {
      if (ctx.signal?.aborted) {
        return err(createAppError('FORBIDDEN', '小宇宙解析已取消', { retryable: true }));
      }
      return err(
        createAppError(
          'INTERNAL_ERROR',
          error instanceof Error ? error.message : '小宇宙解析失败',
          { retryable: true, cause: error },
        ),
      );
    }
  },
};
