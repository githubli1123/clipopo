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
      "url":"https:\\u002F\\u002Fcdn.example.com\\u002Fclip.mp4?sig=1",
      "dup":"https:\\/\\/cdn.example.com\\/clip.mp4?sig=2",
      "hls":"https://cdn.example.com/live.m3u8"
    `;
    const list = extractCleanMediaFromHtml(html);
    expect(list).toHaveLength(2);
    expect(pickBestCleanMedia(list).video?.kind).toBe('mp4');
  });
});
