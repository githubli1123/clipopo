// @vitest-environment jsdom
import type { MediaAsset } from '@clipopo/shared';
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VideoAnalysisActions, VideoAnalysisScope } from './VideoAnalysisActions.js';

let host: HTMLDivElement;
let root: Root;
const showToast = vi.fn();
const onResult = vi.fn();
const source: MediaAsset = {
  id: 'm1',
  kind: 'video',
  sourceUrl: 'https://example.org/video',
  status: 'remote_only',
  durationSec: 90,
};
const audio: MediaAsset = { ...source, kind: 'audio', status: 'local', blobHash: 'b'.repeat(64) };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function render(media: MediaAsset, { hasTimeline = false, hasPreviews = false } = {}) {
  act(() => {
    root.render(
      <StrictMode>
        <VideoAnalysisScope.Provider
          value={{ docId: 'note', hasTimeline, hasPreviews, showToast, onResult }}
        >
          <VideoAnalysisActions media={media} />
        </VideoAnalysisScope.Provider>
        <input />
      </StrictMode>,
    );
  });
  return Array.from(host.querySelectorAll('button'), (button) => button.textContent);
}

it('offers summaries of saved previews only when their source duration is known', () => {
  expect(render(source)).toEqual([]);
  expect(render({ ...source, durationSec: undefined }, { hasPreviews: true })).toEqual([]);
  expect(render({ ...source, durationSec: 0 }, { hasTimeline: true })).toEqual([]);
  expect(render(source, { hasPreviews: true })).toEqual(['Flash 总结', 'Pro 总结']);
  expect(host.textContent).toContain('不含对白');
});

it('requires a timeline to summarize audio and never offers frame extraction for audio', () => {
  expect(render(audio)).toEqual(['语音转写']);
  expect(render(audio, { hasTimeline: true })).toEqual(['语音转写', 'Flash 总结', 'Pro 总结']);
  expect(render({ ...source, kind: 'audio' }, { hasTimeline: true })).toEqual([
    'Flash 总结',
    'Pro 总结',
  ]);
});

it('restores focus after cancellation but respects focus moved during a later request', async () => {
  const cancel = Promise.withResolvers<unknown>();
  const fail = Promise.withResolvers<unknown>();
  const analyzeVideo = vi
    .fn()
    .mockReturnValueOnce(cancel.promise)
    .mockReturnValueOnce(fail.promise);
  vi.stubGlobal('clipopoBridge', { analyzeVideo });
  render(source, { hasPreviews: true });
  const trigger = host.querySelector('button')!;
  act(() => trigger.click());
  expect(trigger.disabled).toBe(true);
  expect(analyzeVideo).toHaveBeenCalledWith({ docId: 'note', mediaId: 'm1', mode: 'flash' });
  expect(document.activeElement).toBe(document.body);
  await act(async () => {
    cancel.resolve({ ok: true, value: null });
    await cancel.promise;
  });
  expect(trigger.disabled).toBe(false);
  expect(document.activeElement).toBe(trigger);
  expect(showToast).not.toHaveBeenCalled();
  act(() => trigger.click());
  const elsewhere = host.querySelector('input')!;
  elsewhere.focus();
  await act(async () => {
    fail.resolve({ ok: false, error: { message: '素材读取失败' } });
    await fail.promise;
  });
  expect(showToast).toHaveBeenCalledWith('素材读取失败');
  expect(document.activeElement).toBe(elsewhere);
  expect(onResult).not.toHaveBeenCalled();
});
