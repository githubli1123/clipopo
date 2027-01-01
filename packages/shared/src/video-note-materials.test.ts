import { describe, expect, it } from 'vitest';
import { videoNoteMaterials, type MediaAsset } from './index.js';

const video: MediaAsset = {
  id: 'v1',
  kind: 'video',
  sourceUrl: 'local://test.mp4',
  status: 'remote_only',
  durationSec: 120,
};
const hash = 'a'.repeat(64);
const root = '![示例](media://v1)\n\n';
const preview = '## 画面预览\n\n![画面预览 00:15](blob://' + hash + ')\n\n[00:15](#t=15)';
const note = {
  kind: 'video_note',
  mediaManifest: [video],
  assetHashes: [hash],
  contentMd: root + preview,
};
const materials = (body: string) => videoNoteMaterials({ ...note, contentMd: root + body });

describe('materials of one synced video note', () => {
  it('keeps only matching timestamps from the most recent timeline and ignores code and personal sections', () => {
    const lines = [
      '## 字幕与时间轴',
      '[00:00](#t=0) 旧字幕',
      '## 语音转写与时间轴',
      '[01:00](#t=60) 对白',
      '[01:05](#t=59) 无效',
      '[02:00](#t=120) 越界',
      '随手记录',
      '## 笔记',
      '[01:01](#t=61) 批注',
      '~~~md',
      '## 字幕与时间轴',
      '[00:00](#t=0) 示例',
      '~~~',
    ];
    expect(materials(lines.join('\r\n\r\n'))?.text).toBe('[01:00](#t=60) 对白');
    expect(materials('[00:00](#t=0) 随笔')?.text).toBe('');
  });
  it('checks ownership, labels, chronological order and timestamps of saved images', () => {
    expect(materials(preview)?.frames).toEqual([{ hash, startSec: 15 }]);
    expect(materials(preview.replace('00:15', '00:14'))?.frames).toEqual([]);
    expect(materials(preview.replace('#t=15', '#t=13'))?.frames).toEqual([]);
    expect(videoNoteMaterials({ ...note, assetHashes: [] })?.frames).toEqual([]);
    const frame = '[00:20](#t=20)\n\n![视频原帧](blob://' + hash + ')';
    expect(materials([preview, '## 关键帧与时间点', frame, frame].join('\n\n'))?.frames).toEqual([
      { hash, startSec: 20 },
    ]);
  });
  it('requires one referenced source and never treats an article or decorative video as a video note', () => {
    expect(videoNoteMaterials({ ...note, kind: 'article_clip' })).toBeUndefined();
    expect(
      videoNoteMaterials({ ...note, mediaManifest: [video, { ...video, id: 'v2' }] }),
    ).toBeUndefined();
    expect(
      videoNoteMaterials({ ...note, mediaManifest: [{ ...video, role: 'decorative' }] }),
    ).toBeUndefined();
    expect(videoNoteMaterials({ ...note, contentMd: preview })).toBeUndefined();
  });
});
