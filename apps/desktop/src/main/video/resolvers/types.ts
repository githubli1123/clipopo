import type { LoggerPort } from '@clipopo/core';
import type {
  AppError,
  ClipUrlRouteResult,
  Result,
  VideoPlatform,
  VideoTranscriptSegment,
} from '@clipopo/shared';
import type { VideoJobStage } from '../../../shared/ipc.js';
import type { YtDlpRequestOptions, YtDlpService } from '../ytdlp-service.js';

export type VideoTraceCallback = (stage: VideoJobStage, method: string, detail: string) => void;

export interface ResolvedVideoSource {
  readonly normalizedUrl: string;
  readonly platform: VideoPlatform;
  readonly videoId?: string;
  readonly title: string;
  readonly uploader?: string;
  readonly durationSec?: number;
  readonly thumbnailUrl?: string;
  readonly filesizeApprox?: number;
  readonly width?: number;
  readonly height?: number;
  readonly webpageUrl?: string;
  readonly directAudioUrl?: string;
  readonly isAudioOnly?: boolean;
  readonly refererUrl?: string;
}

export interface VideoSourceResolverContext {
  readonly url: string;
  readonly route: ClipUrlRouteResult;
  readonly ytDlp: Pick<YtDlpService, 'dumpMetadata'>;
  readonly ytDlpOpts: YtDlpRequestOptions;
  readonly getCookieHeader: (url: string) => Promise<string>;
  readonly logger: LoggerPort;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly onTrace?: VideoTraceCallback;
}

export interface FastSubtitleResult {
  readonly language: string | null;
  readonly segments: readonly VideoTranscriptSegment[];
}

export interface VideoSourceResolver {
  readonly id: string;
  canHandle(url: string, route: ClipUrlRouteResult): boolean;
  resolveMetadata(ctx: VideoSourceResolverContext): Promise<Result<ResolvedVideoSource, AppError>>;
  fetchFastSubtitles?(ctx: VideoSourceResolverContext): Promise<FastSubtitleResult | null>;
}
