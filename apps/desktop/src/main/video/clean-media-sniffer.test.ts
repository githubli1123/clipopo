import { describe, expect, it } from 'vitest';
import {
  extractCleanMediaFromHtml,
  isCleanMediaCandidateUrl,
  pickBestCleanMedia,
} from './clean-media-sniffer.js';

describe('clean-media-sniffer', () => {
  it('rejects DASH range fragments, .m4s segments, static assets, and localhost URLs', () => {
    expect(isCleanMediaCandidateUrl('https://cdn.example.com/seg-1.m4s')).toBeNull();
    expect(isCleanMediaCandidateUrl('https://cdn.example.com/video.mp4?range=0-1024')).toBeNull();
    expect(isCleanMediaCandidateUrl('https://cdn.example.com/v2/range/prot/abc')).toBeNull();
    expect(
      isCleanMediaCandidateUrl('https://cdn.example.com/video.mp4?bytestart=0&byteend=99'),
    ).toBeNull();
    expect(isCleanMediaCandidateUrl('https://cdn.example.com/poster.jpg')).toBeNull();
    expect(isCleanMediaCandidateUrl('http://127.0.0.1:8080/video.mp4')).toBeNull();
    expect(isCleanMediaCandidateUrl('http://10.0.0.5/video.mp4')).toBeNull();
    expect(isCleanMediaCandidateUrl('http://169.254.169.254/latest/meta-data/')).toBeNull();
    expect(isCleanMediaCandidateUrl('http://192.168.1.10/cam.mp4')).toBeNull();
    expect(isCleanMediaCandidateUrl('blob:https://www.douyin.com/1234')).toBeNull();
  });

  it('accepts clean manifests, complete mp4 files, and known video CDNs', () => {
    expect(isCleanMediaCandidateUrl('https://cdn.example.com/master.m3u8?token=x')).toEqual({
      kind: 'manifest',
      url: 'https://cdn.example.com/master.m3u8?token=x',
    });
    expect(isCleanMediaCandidateUrl('https://cdn.example.com/stream.mpd')).toEqual({
      kind: 'manifest',
      url: 'https://cdn.example.com/stream.mpd',
    });
    expect(isCleanMediaCandidateUrl('https://v26-web.douyinvod.com/abc/video/tos')).toEqual({
      kind: 'mp4',
      url: 'https://v26-web.douyinvod.com/abc/video/tos',
    });
    expect(isCleanMediaCandidateUrl('https://sns-video-bd.xhscdn.com/stream/110/demo.mp4')).toEqual(
      {
        kind: 'mp4',
        url: 'https://sns-video-bd.xhscdn.com/stream/110/demo.mp4',
      },
    );
    expect(isCleanMediaCandidateUrl('https://cdn.example.com/audio.m4a')).toEqual({
      kind: 'audio',
      url: 'https://cdn.example.com/audio.m4a',
    });
  });

  it('unescapes HTML/JSON media URLs, deduplicates by path, and prefers mp4 over manifest', () => {
    const html = `
      "url":"https:\\u002F\\u002Fcdn.example.com\\u002Fclip.mp4?sig=1&amp;v=1",
      "dup":"https:\\/\\/cdn.example.com\\/clip.mp4?sig=2",
      "hls":"https://cdn.example.com/live.m3u8"
    `;
    const list = extractCleanMediaFromHtml(html);
    expect(list).toHaveLength(2);
    expect(list[0]?.url).toContain('sig=1&v=1');
    expect(pickBestCleanMedia(list).video?.kind).toBe('mp4');
  });

  it('classifies Douyin audio/video_only streams and builds dashPair & fallbackVideoUrls', () => {
    const audioUrl = 'https://v26-web.douyinvod.com/abc/video/tos?mime_type=audio_mp4&a=1';
    const videoOnlyUrl =
      'https://v26-web.douyinvod.com/abc/video/tos?mime_type=video_mp4&is_dash=1';
    const altVideoUrl = 'https://v26-web.douyinvod.com/def/video/tos?mime_type=video_mp4';

    expect(isCleanMediaCandidateUrl(audioUrl)?.kind).toBe('audio');
    expect(
      isCleanMediaCandidateUrl('https://cdn.example.com/stream', 'audio/mp4; codecs="mp4a"')?.kind,
    ).toBe('audio');
    expect(isCleanMediaCandidateUrl(videoOnlyUrl)?.kind).toBe('video_only');
    expect(isCleanMediaCandidateUrl(altVideoUrl)?.kind).toBe('mp4');

    const picked = pickBestCleanMedia([
      { kind: 'video_only', url: videoOnlyUrl },
      { kind: 'audio', url: audioUrl },
      { kind: 'mp4', url: altVideoUrl },
    ]);
    expect(picked.dashPair).toEqual({ videoUrl: videoOnlyUrl, audioUrl });
    expect(picked.video?.url).toBe(altVideoUrl);
    expect(picked.fallbackVideoUrls).toEqual([videoOnlyUrl]);

    const pairedDouyin = pickBestCleanMedia([
      { kind: 'mp4', url: altVideoUrl },
      { kind: 'audio', url: audioUrl },
    ]);
    expect(pairedDouyin.dashPair).toEqual({ videoUrl: altVideoUrl, audioUrl });

    const html = `"v":"https:\\u002F\\u002Fv26-web.douyinvod.com\\u002Fxyz\\u002Fplay?mime_type=video_mp4&amp;a=1"`;
    expect(extractCleanMediaFromHtml(html)).toEqual([
      {
        kind: 'mp4',
        url: 'https://v26-web.douyinvod.com/xyz/play?mime_type=video_mp4&a=1',
      },
    ]);
  });
});
