import type { ClipUrlRouteResult } from '@clipopo/shared';
import { bilibiliResolver } from './bilibili-resolver.js';
import { douyinResolver } from './douyin-resolver.js';
import { genericYtDlpResolver } from './generic-ytdlp-resolver.js';
import type { VideoSourceResolver } from './types.js';
import { xiaoyuzhouResolver } from './xiaoyuzhou-resolver.js';
import { youtubeResolver } from './youtube-resolver.js';

export const DEFAULT_VIDEO_SOURCE_RESOLVERS: readonly VideoSourceResolver[] = [
  bilibiliResolver,
  youtubeResolver,
  douyinResolver,
  xiaoyuzhouResolver,
  genericYtDlpResolver,
];

export function pickVideoSourceResolver(
  url: string,
  route: ClipUrlRouteResult,
  resolvers: readonly VideoSourceResolver[] = DEFAULT_VIDEO_SOURCE_RESOLVERS,
): VideoSourceResolver {
  return resolvers.find((r) => r.canHandle(url, route)) ?? genericYtDlpResolver;
}

export type {
  FastSubtitleResult,
  ResolvedVideoSource,
  VideoSourceResolver,
  VideoSourceResolverContext,
  VideoTraceCallback,
} from './types.js';
