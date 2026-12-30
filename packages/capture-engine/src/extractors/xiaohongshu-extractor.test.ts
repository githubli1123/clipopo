import { parseHTML } from 'linkedom';
import { expect, it } from 'vitest';
import { extractXiaohongshuState } from './xiaohongshu-extractor.js';

const cover = 'https://sns-webpic-qc.xhscdn.com/cover.webp';
const movie = 'https://sns-video-qc.xhscdn.com/live.mp4';

function extract(note: unknown) {
  const { document } = parseHTML('<html><body></body></html>');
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
