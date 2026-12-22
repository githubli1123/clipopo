import { describe, expect, it } from 'vitest';
import { extractDouyinStreamsFromJson, isGenericDouyinTitle } from './douyin-page-streams.js';

describe('douyin-page-streams', () => {
  it('extracts matched targetVideoId, title, poster, and muxed URLs from URL-encoded RENDER_DATA', () => {
    const payload = {
      app: {
        list: [
          {
            aweme_id: '111',
            desc: 'Wrong video',
            video: {
              play_addr: { url_list: ['https://v26-web.douyinvod.com/wrong.mp4'] },
            },
          },
          {
            aweme_id: '7675710487983639859',
            desc: '实测抖音标题 #科技',
            video: {
              cover: { url_list: ['https://p3-pc-sign.douyinpic.com/cover.jpeg'] },
              play_addr: { url_list: ['https://v26-web.douyinvod.com/muxed-main.mp4'] },
              bit_rate: [
                { play_addr: { url_list: ['https://v26-web.douyinvod.com/muxed-alt.mp4'] } },
              ],
              bit_rate_audio: [
                {
                  audio_meta: {
                    url_list: {
                      main_url: 'https://v26-web.douyinvod.com/audio-only?mime_type=audio_mp4',
                    },
                  },
                },
              ],
            },
          },
        ],
      },
    };
    const encoded = encodeURIComponent(JSON.stringify(payload));
    const parsed = extractDouyinStreamsFromJson(encoded, '7675710487983639859');
    expect(parsed.title).toBe('实测抖音标题 #科技');
    expect(parsed.poster).toBe('https://p3-pc-sign.douyinpic.com/cover.jpeg');
    expect(parsed.muxedVideoUrls).toEqual([
      'https://v26-web.douyinvod.com/muxed-main.mp4',
      'https://v26-web.douyinvod.com/muxed-alt.mp4',
    ]);
    expect(parsed.dashPair).toEqual({
      videoUrl: 'https://v26-web.douyinvod.com/muxed-main.mp4',
      audioUrl: 'https://v26-web.douyinvod.com/audio-only?mime_type=audio_mp4',
    });
  });

  it('decodes base64 URLs inside video_model.dynamic_video', () => {
    const vUrl = 'https://v26-web.douyinvod.com/dyn/v.mp4?is_dash=1';
    const aUrl = 'https://v26-web.douyinvod.com/dyn/a?mime_type=audio_mp4';
    const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');
    const routerData = JSON.stringify({
      aweme: {
        detail: {
          awemeId: '777',
          desc: 'Dynamic DASH video',
          video: {
            video_model: JSON.stringify({
              dynamic_video: {
                dynamic_video_list: [{ main_url: b64(vUrl) }],
                dynamic_audio_list: [{ main_url: b64(aUrl) }],
              },
            }),
          },
        },
      },
    });
    const parsed = extractDouyinStreamsFromJson(routerData, '777');
    expect(parsed.title).toBe('Dynamic DASH video');
    expect(parsed.dashPair).toEqual({ videoUrl: vUrl, audioUrl: aUrl });
  });

  it('detects generic Douyin page titles', () => {
    expect(isGenericDouyinTitle('')).toBe(true);
    expect(isGenericDouyinTitle('抖音-记录美好生活')).toBe(true);
    expect(isGenericDouyinTitle('https://www.douyin.com/video/123')).toBe(true);
    expect(isGenericDouyinTitle('真正的视频标题')).toBe(false);
  });
});
