import { parseHTML } from 'linkedom';
import { expect, it } from 'vitest';
import { extractXiaohongshuState } from './xiaohongshu-extractor.js';

const cover = 'https://sns-webpic-qc.xhscdn.com/cover.webp';
const movie = 'https://sns-video-qc.xhscdn.com/live.mp4';

function extract(note: unknown, html = '', duration?: number) {
  const { document } = parseHTML('<html><body>' + html + '</body></html>');
  if (duration !== undefined) {
    const player = document.querySelector('.media-container video');
    Object.defineProperty(player, 'duration', { value: duration });
  }
  const win = { __INITIAL_STATE__: { note: { noteDetailMap: { entry: { note } } } } };
  return extractXiaohongshuState(document, win, 200).mediaHints;
}

it('keeps the order and identity of stills and Live Photos even when a motion URL is missing', () => {
  const hints = extract({
    imageList: [
      { urlDefault: cover, livePhoto: true, stream: { EF5: [], EF4: [{ masterUrl: movie }] } },
      { urlDefault: cover + '?2', livePhoto: false },
      { urlDefault: cover + '?3', livePhoto: true, stream: { EF4: [] } },
    ],
  });
  expect(hints).toMatchObject([
    { kind: 'live_photo', url: cover, motionUrl: movie, alt: '实况图 1' },
    { kind: 'image', url: cover + '?2', alt: '图片 2' },
    { kind: 'live_photo', url: cover + '?3', alt: '实况图 3' },
  ]);
  expect(hints[2]).not.toHaveProperty('motionUrl');
});

it('selects a usable video stream instead of replacing the player with its poster', () => {
  const note = { type: 'video', title: '演示', imageList: [{ urlDefault: cover }] };
  const stream = {
    EF4: [{ masterUrl: 'javascript:invalid' }, { backupUrls: [null, movie] }],
  };
  expect(extract({ ...note, video: { media: { stream } } })).toMatchObject([
    { kind: 'video', url: movie, posterUrl: cover, title: '演示' },
  ]);
  expect(extract(note)).toEqual([]);
});

const redNote = {
  type: 'video',
  imageList: [{ urlDefault: 'http://image.rednotecdn.com/cover.webp' }],
  video: { media: { stream: { h264: [{ masterUrl: 'http://sns-v11.rednotecdn.com/clip.mp4' }] } } },
};
const player = '<div id="noteContainer"><div class="media-container"><video></video></div></div>';
const clock = '<meta name="og:videotime" content="00:30">';

it('upgrades RedNote streams and posters and reads fractional seconds from the main player', () => {
  const hints = extract(redNote, '<video></video>' + player + clock, 29.96);
  expect(hints).toMatchObject([
    {
      kind: 'video',
      url: 'https://sns-v11.rednotecdn.com/clip.mp4',
      posterUrl: 'https://image.rednotecdn.com/cover.webp',
      durationSec: 29.96,
    },
  ]);
});

it('uses a formatted video clock before playback metadata loads, never an unqualified number', () => {
  expect(extract(redNote, player + clock, Number.NaN)[0]?.durationSec).toBe(30);
  expect(extract(redNote, '<meta property="og:videotime" content="1:12:34">')[0]?.durationSec).toBe(
    4354,
  );
  for (const raw of ['30000', '00:99', '0:61:03', '00:00']) {
    expect(extract(redNote, player + clock.replace('00:30', raw), Infinity)[0]).not.toHaveProperty(
      'durationSec',
    );
  }
});

it('keeps the main video duration off Live Photos and upgrades only known CDN hosts', () => {
  const hints = extract(
    {
      imageList: [
        {
          urlDefault: cover,
          livePhoto: true,
          stream: { EF4: [{ masterUrl: 'http://sns-v11.rednotecdn.com/live.mp4' }] },
        },
        { urlDefault: 'http://notrednotecdn.com/still.jpg' },
      ],
    },
    player + clock,
    12,
  );
  expect(hints).toMatchObject([
    { kind: 'live_photo', motionUrl: 'https://sns-v11.rednotecdn.com/live.mp4' },
    { kind: 'image', url: 'http://notrednotecdn.com/still.jpg' },
  ]);
  expect(hints[0]).not.toHaveProperty('durationSec');
});
