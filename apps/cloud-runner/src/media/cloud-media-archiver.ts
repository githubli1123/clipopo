import { createHash } from 'node:crypto';
import type { LoggerPort } from '@clipopo/core';
import {
  sanitizeDiagnosticUrl,
  type DocumentMediaItemPatch,
  type MediaAsset,
} from '@clipopo/shared';
import { request as pwRequest } from 'playwright-core';
import type { CapturedCookieEntry } from '../browser/playwright-capturer.js';
import type { ServerRunnerClient } from '../client/server-runner-client.js';
import type { ResolvedPlaywrightProxy } from '../egress/proxy-resolver.js';
import type { RunnerNetworkGuard } from '../security/network-guard.js';
import { fetchDirectSafe, fetchViaProxySafe } from './safe-media-transport.js';

function buildCookieHeader(
  url: string,
  cookies: readonly CapturedCookieEntry[],
): string | undefined {
  if (cookies.length === 0) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname || '/';
  const matched = cookies.filter((c) => {
    const dom = c.domain.toLowerCase().replace(/^\./, '');
    const domainMatch = host === dom || host.endsWith(`.${dom}`);
    const pathMatch = path.startsWith(c.path || '/');
    return domainMatch && pathMatch;
  });
  return matched.length > 0 ? matched.map((c) => `${c.name}=${c.value}`).join('; ') : undefined;
}

export async function archiveCloudJobMedia(params: {
  readonly jobId: string;
  readonly leaseId: string;
  readonly mediaWorkList: readonly MediaAsset[];
  readonly refererUrl: string;
  readonly cookies: readonly CapturedCookieEntry[];
  readonly proxy: ResolvedPlaywrightProxy | undefined;
  readonly userAgent: string;
  readonly timeoutMs: number;
  readonly networkGuard: RunnerNetworkGuard;
  readonly serverClient: ServerRunnerClient;
  readonly logger: LoggerPort;
  readonly signal?: AbortSignal;
}): Promise<DocumentMediaItemPatch[]> {
  const { mediaWorkList, jobId, leaseId, serverClient, networkGuard, logger } = params;
  if (mediaWorkList.length === 0) {
    return [];
  }

  const proxyApiCtx = params.proxy
    ? await pwRequest.newContext({ proxy: params.proxy, userAgent: params.userAgent })
    : null;

  const uploadCache = new Map<
    string,
    Promise<{ readonly hash: string | null; readonly oversized?: boolean }>
  >();

  const fetchAndUpload = (
    mediaUrl: string,
    allowVideo: boolean,
  ): Promise<{ readonly hash: string | null; readonly oversized?: boolean }> => {
    const cacheKey = `${allowVideo ? 'v:' : 'i:'}${mediaUrl}`;
    const existing = uploadCache.get(cacheKey);
    if (existing) return existing;

    const task = (async (): Promise<{
      readonly hash: string | null;
      readonly oversized?: boolean;
    }> => {
      const cookie = buildCookieHeader(mediaUrl, params.cookies);
      const attempts: Array<Record<string, string>> = [
        {
          'user-agent': params.userAgent,
          referer: params.refererUrl,
          ...(cookie ? { cookie } : {}),
        },
        { 'user-agent': params.userAgent },
      ];

      let lastOversized = false;
      for (const headers of attempts) {
        const fetched = proxyApiCtx
          ? await fetchViaProxySafe({
              apiCtx: proxyApiCtx,
              url: mediaUrl,
              headers,
              allowVideo,
              networkGuard,
              timeoutMs: params.timeoutMs,
            })
          : await fetchDirectSafe({
              url: mediaUrl,
              headers,
              allowVideo,
              networkGuard,
              timeoutMs: params.timeoutMs,
              signal: params.signal,
            });
        if (fetched.kind === 'oversized') {
          lastOversized = true;
          break;
        }
        if (fetched.kind === 'failed') {
          continue;
        }
        const hash = createHash('sha256').update(fetched.bytes).digest('hex');
        const checkRes = await serverClient.checkBlobs(jobId, leaseId, [hash], params.signal);
        if (checkRes.missing.includes(hash)) {
          await serverClient.uploadBlob({
            jobId,
            leaseId,
            hash,
            bytes: fetched.bytes,
            mimeType: fetched.mimeType,
            signal: params.signal,
          });
        }
        return { hash };
      }

      logger.warn('cloud media fetch skipped or failed', {
        jobId,
        url: sanitizeDiagnosticUrl(mediaUrl),
        oversized: lastOversized,
      });
      return { hash: null, oversized: lastOversized };
    })();

    uploadCache.set(cacheKey, task);
    return task;
  };

  try {
    const patches = new Array<DocumentMediaItemPatch | undefined>(mediaWorkList.length);
    let cursor = 0;

    const worker = async (): Promise<void> => {
      while (cursor < mediaWorkList.length) {
        const idx = cursor++;
        const item = mediaWorkList[idx];
        if (!item) continue;

        if (item.kind === 'image') {
          const res = await fetchAndUpload(item.sourceUrl, false);
          patches[idx] = res.hash
            ? { mediaId: item.id, blobHash: res.hash, status: 'local' }
            : { mediaId: item.id, status: res.oversized ? 'remote_only' : 'failed' };
          continue;
        }

        if (item.kind === 'live_photo') {
          const still = await fetchAndUpload(item.sourceUrl, false);
          const motion = item.motionUrl ? await fetchAndUpload(item.motionUrl, true) : null;
          patches[idx] = {
            mediaId: item.id,
            blobHash: still.hash,
            posterBlobHash: still.hash,
            motionBlobHash: motion?.hash ?? null,
            ...(!motion?.hash && !motion?.oversized ? { archiveState: 'failed' as const } : {}),
            status: still.hash ? 'local' : still.oversized ? 'remote_only' : 'failed',
          };
          continue;
        }

        if (item.kind === 'video') {
          const poster = item.posterUrl
            ? await fetchAndUpload(item.posterUrl, false)
            : { hash: null };
          if (item.role === 'decorative') {
            const clip = await fetchAndUpload(item.sourceUrl, true);
            if (clip.hash) {
              patches[idx] = {
                mediaId: item.id,
                blobHash: clip.hash,
                ...(poster.hash ? { posterBlobHash: poster.hash } : {}),
                status: 'local',
                archiveState: 'archived',
              };
              continue;
            }
          }
          if (poster.hash) {
            patches[idx] = {
              mediaId: item.id,
              posterBlobHash: poster.hash,
              status: 'remote_only',
              archiveState: 'metadata_only',
            };
          }
        }
      }
    };

    const concurrency = Math.min(4, Math.max(1, mediaWorkList.length));
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    return patches.filter((p): p is DocumentMediaItemPatch => p !== undefined);
  } finally {
    await proxyApiCtx?.dispose().catch(() => undefined);
  }
}
