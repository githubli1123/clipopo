import { describe, expect, it } from 'vitest';
import {
  CAPTURE_DOM_ATTRS,
  CaptureMediaHintSchema,
  DEFAULT_VIDEO_SAFETY_VALVES,
  MediaAssetSchema,
  ToolchainStatusSchema,
  VideoClipSettingsSchema,
  buildPlatformTimestampUrl,
  classifyClipUrl,
  evaluateVideoAutoArchive,
  formatVideoTimestamp,
  formatVideoTimestampLink,
  isXiaohongshuPostUrl,
  isXiaohongshuVideoPost,
  normalizeBilibiliVideoUrl,
  parseVideoTimestampHash,
} from './index.js';

describe('@clipopo/shared video contracts and helpers', () => {
  it('extends CAPTURE_DOM_ATTRS and media schemas backward-compatibly', () => {
    expect(CAPTURE_DOM_ATTRS.mediaDuration).toBe('data-clipopo-duration');
    expect(CAPTURE_DOM_ATTRS.mediaDecorative).toBe('data-clipopo-decorative');

    const hint = CaptureMediaHintSchema.parse({
      kind: 'video',
      url: 'https://cdn.example.com/loop.mp4',
      durationSec: 6.5,
      role: 'decorative',
    });
    expect(hint.role).toBe('decorative');
    expect(hint.durationSec).toBe(6.5);

    const legacyAsset = MediaAssetSchema.parse({
      id: 'm1',
      kind: 'video',
      sourceUrl: 'https://player.vimeo.com/video/123?h=abc',
      status: 'remote_only',
    });
    expect(legacyAsset.durationSec).toBeUndefined();
    expect(legacyAsset.role).toBeUndefined();
    expect(legacyAsset.archiveState).toBeUndefined();

    const fullAsset = MediaAssetSchema.parse({
      id: 'm2',
      kind: 'video',
      sourceUrl: 'https://player.vimeo.com/video/123?h=abc',
      durationSec: 140,
      role: 'content',
      archiveState: 'needs_confirm',
      status: 'remote_only',
    });
    expect(fullAsset.archiveState).toBe('needs_confirm');
  });

  it('validates VideoClipSettingsSchema defaults and ToolchainStatusSchema', () => {
    const settings = VideoClipSettingsSchema.parse({});
    expect(settings.preset).toBe('full_archive');
    expect(settings.noteStyle).toBe('concise');
    expect(settings.safetyValves).toEqual(DEFAULT_VIDEO_SAFETY_VALVES);
    expect(settings.safetyValves.qualityCap).toBe('720p');

    const status = ToolchainStatusSchema.parse({
      ffmpeg: { tool: 'ffmpeg', ready: true, source: 'bundled', path: '/bin/ffmpeg' },
      ffprobe: { tool: 'ffprobe', ready: true, source: 'bundled', path: '/bin/ffprobe' },
      ytdlp: { tool: 'yt-dlp', ready: true, source: 'user_data', version: '2026.12.01' },
      jsRuntime: { tool: 'js-runtime', ready: false, source: 'missing' },
    });
    expect(status.ytdlp.source).toBe('user_data');
    expect(status.jsRuntime.ready).toBe(false);
  });

  it('classifies video URLs vs article URLs accurately including share text', () => {
    expect(
      classifyClipUrl('【B站】快来看看 https://www.bilibili.com/video/BV1xx411c7mD?p=2 推荐！'),
    ).toEqual({
      kind: 'video',
      platform: 'bilibili',
      videoId: 'BV1xx411c7mD',
    });
    expect(classifyClipUrl('https://www.bilibili.com/video/av170001')).toEqual({
      kind: 'video',
      platform: 'bilibili',
      videoId: 'av170001',
    });
    expect(classifyClipUrl('https://www.bilibili.com/bangumi/play/ep123456')).toEqual({
      kind: 'video',
      platform: 'bilibili',
      videoId: 'ep123456',
    });
    expect(classifyClipUrl('https://b23.tv/abc123')).toEqual({
      kind: 'video',
      platform: 'bilibili',
    });
    expect(classifyClipUrl('https://www.bilibili.com/read/cv12345')).toEqual({ kind: 'article' });
    expect(classifyClipUrl('https://space.bilibili.com/12345')).toEqual({ kind: 'article' });
    expect(classifyClipUrl('https://t.bilibili.com/987654')).toEqual({ kind: 'article' });

    expect(classifyClipUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toEqual({
      kind: 'video',
      platform: 'youtube',
      videoId: 'dQw4w9WgXcQ',
    });
    expect(classifyClipUrl('https://youtu.be/dQw4w9WgXcQ?t=42')).toEqual({
      kind: 'video',
      platform: 'youtube',
      videoId: 'dQw4w9WgXcQ',
    });
    expect(classifyClipUrl('https://youtube.com/shorts/abc_123')).toEqual({
      kind: 'video',
      platform: 'youtube',
      videoId: 'abc_123',
    });
    expect(classifyClipUrl('https://www.youtube.com/live/live99')).toEqual({
      kind: 'video',
      platform: 'youtube',
      videoId: 'live99',
    });
    expect(classifyClipUrl('https://www.youtube.com/embed/emb42')).toEqual({
      kind: 'video',
      platform: 'youtube',
      videoId: 'emb42',
    });

    expect(classifyClipUrl('https://vimeo.com/1255049710')).toEqual({
      kind: 'video',
      platform: 'vimeo',
      videoId: '1255049710',
    });
    expect(classifyClipUrl('https://player.vimeo.com/video/1255049710?h=7dc4f241f3')).toEqual({
      kind: 'video',
      platform: 'vimeo',
      videoId: '1255049710',
    });

    expect(classifyClipUrl('https://v.douyin.com/iAbCdEf/')).toEqual({
      kind: 'video',
      platform: 'douyin',
    });
    expect(classifyClipUrl('https://www.douyin.com/video/7400000000000000001')).toEqual({
      kind: 'video',
      platform: 'douyin',
      videoId: '7400000000000000001',
    });
    expect(classifyClipUrl('https://www.iesdouyin.com/share/video/7400000000000000002/')).toEqual({
      kind: 'video',
      platform: 'douyin',
      videoId: '7400000000000000002',
    });

    expect(classifyClipUrl('https://www.xiaohongshu.com/explore/6b2008b1')).toEqual({
      kind: 'article',
    });
    expect(classifyClipUrl('https://www.xiaoyuzhoufm.com/episode/65abc123def456')).toEqual({
      kind: 'video',
      platform: 'xiaoyuzhou',
      videoId: '65abc123def456',
    });
    expect(classifyClipUrl('https://xhslink.com/o/6q8Lri9pGMr')).toEqual({ kind: 'article' });
    expect(classifyClipUrl('https://openai.com/zh-Hans-CN/index/meet-skydive/')).toEqual({
      kind: 'article',
    });
    expect(classifyClipUrl('not a url')).toEqual({ kind: 'article' });
  });

  it('requires a matching video landing page before routing a mixed-platform post', () => {
    const short = 'https://xhslink.com/o/6EqXuKxKzON';
    const note = 'https://www.xiaohongshu.com/explore/6b2008b1';
    const landing = 'https://www.rednote.com/discovery/item/6b2008b1?share=1&type=video';
    expect(classifyClipUrl(landing)).toEqual({ kind: 'article' });
    expect(isXiaohongshuPostUrl(short)).toBe(true);
    expect(isXiaohongshuPostUrl(note)).toBe(true);
    expect(isXiaohongshuPostUrl('https://www.rednote.com/explore/')).toBe(false);
    expect(isXiaohongshuVideoPost(short, landing)).toBe(true);
    expect(isXiaohongshuVideoPost(note, landing)).toBe(true);
    expect(isXiaohongshuVideoPost(short, note + '?type=video')).toBe(true);
    expect(isXiaohongshuVideoPost(note + '?type=normal', landing)).toBe(false);
    expect(isXiaohongshuVideoPost(note + '1', landing)).toBe(false);
    expect(isXiaohongshuVideoPost(short, note)).toBe(false);
    expect(isXiaohongshuVideoPost(short, note + '?type=normal')).toBe(false);
    expect(isXiaohongshuVideoPost(short, landing.replace('com/', 'com.example.org/'))).toBe(false);
    expect(isXiaohongshuVideoPost('https://example.org/post', landing)).toBe(false);
  });

  it('formats and parses video timestamps and platform deep links', () => {
    expect(formatVideoTimestamp(-5)).toBe('00:00');
    expect(formatVideoTimestamp(Number.NaN)).toBe('00:00');
    expect(formatVideoTimestamp(83.9)).toBe('01:23');
    expect(formatVideoTimestamp(3725)).toBe('01:02:05');

    expect(formatVideoTimestampLink(83)).toBe('[01:23](#t=83)');
    expect(formatVideoTimestampLink(-10)).toBe('[00:00](#t=0)');

    expect(parseVideoTimestampHash('#t=83')).toBe(83);
    expect(parseVideoTimestampHash('https://example.com/note#t=12.5')).toBe(12.5);
    expect(parseVideoTimestampHash('https://example.com/note')).toBeNull();
    expect(parseVideoTimestampHash('#t=-3')).toBeNull();

    expect(buildPlatformTimestampUrl('https://www.youtube.com/watch?v=abc', 95)).toBe(
      'https://www.youtube.com/watch?v=abc&t=95',
    );
    expect(buildPlatformTimestampUrl('https://www.bilibili.com/video/BV1xx', 120)).toBe(
      'https://www.bilibili.com/video/BV1xx?t=120',
    );
    expect(buildPlatformTimestampUrl('https://player.vimeo.com/video/123?h=xyz', 45)).toBe(
      'https://player.vimeo.com/video/123?h=xyz#t=45s',
    );
    expect(buildPlatformTimestampUrl('https://example.com/post', 45)).toBe(
      'https://example.com/post',
    );
    expect(buildPlatformTimestampUrl('javascript:alert(1)', 10)).toBeNull();

    expect(
      normalizeBilibiliVideoUrl(
        'https://www.bilibili.com/video/BV1xx411c7mD/?spm_id_from=333.1007&vd_source=abc&p=2',
      ),
    ).toBe('https://www.bilibili.com/video/BV1xx411c7mD?p=2');
    expect(
      normalizeBilibiliVideoUrl('https://m.bilibili.com/video/BV1xx411c7mD?p=1&from=search'),
    ).toBe('https://www.bilibili.com/video/BV1xx411c7mD');
    expect(normalizeBilibiliVideoUrl('https://b23.tv/abc123')).toBe('https://b23.tv/abc123');
  });

  it('evaluates auto-archive decisions across presets and safety valves', () => {
    expect(
      evaluateVideoAutoArchive({
        preset: 'full_archive',
        role: 'decorative',
        contentVideoCountInPage: 1,
      }),
    ).toEqual({ action: 'skip_decorative', reason: 'decorative' });

    expect(
      evaluateVideoAutoArchive({
        preset: 'lightweight',
        contentVideoCountInPage: 1,
      }),
    ).toEqual({ action: 'metadata_only', reason: 'preset_lightweight' });

    expect(
      evaluateVideoAutoArchive({
        preset: 'notes_only',
        contentVideoCountInPage: 4,
      }),
    ).toEqual({ action: 'download_and_discard' });

    expect(
      evaluateVideoAutoArchive({
        preset: 'full_archive',
        contentVideoCountInPage: 2,
        estimatedBytes: DEFAULT_VIDEO_SAFETY_VALVES.maxAutoArchiveBytes,
        durationSec: DEFAULT_VIDEO_SAFETY_VALVES.maxAutoArchiveDurationSec,
      }),
    ).toEqual({ action: 'archive' });

    expect(
      evaluateVideoAutoArchive({
        preset: 'full_archive',
        contentVideoCountInPage: 3,
      }),
    ).toEqual({ action: 'needs_confirm', reason: 'multi_video_page' });

    expect(
      evaluateVideoAutoArchive({
        preset: 'full_archive',
        contentVideoCountInPage: 1,
        estimatedBytes: DEFAULT_VIDEO_SAFETY_VALVES.maxAutoArchiveBytes + 1,
      }),
    ).toEqual({ action: 'needs_confirm', reason: 'exceeds_size_limit' });

    expect(
      evaluateVideoAutoArchive({
        preset: 'full_archive',
        contentVideoCountInPage: 1,
        durationSec: DEFAULT_VIDEO_SAFETY_VALVES.maxAutoArchiveDurationSec + 1,
      }),
    ).toEqual({ action: 'needs_confirm', reason: 'exceeds_duration_limit' });
  });
});
