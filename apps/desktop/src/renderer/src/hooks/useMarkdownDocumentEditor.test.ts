// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import {
  useMarkdownDocumentEditor,
  type UseMarkdownDocumentEditorResult,
} from './useMarkdownDocumentEditor.js';

it('keeps the source after autosave, view switches, title changes and visual edits', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  const onSave = vi.fn<(id: string, title: string, md: string) => Promise<boolean>>(() =>
    Promise.resolve(true),
  );
  let current: UseMarkdownDocumentEditorResult | undefined;
  function Harness({ sourceView }: { sourceView: boolean }) {
    current = useMarkdownDocumentEditor({
      docId: '1',
      docTitle: 'title',
      docContentMd: 'old',
      sourceView,
      onSave,
      onPickImages: () => undefined,
    });
    return null;
  }
  const show = (sourceView: boolean) =>
    act(() => Promise.resolve(root.render(createElement(Harness, { sourceView }))));
  const md =
    'new text\n\n[article][1] ![pic][2]\n\n[1]: https://example.com\n[2]: https://example.com/img.jpg\n';
  try {
    await show(false);
    await show(true);
    await act(() => Promise.resolve(current?.setDraftContentFromSource(md)));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(onSave).toHaveBeenCalledExactlyOnceWith('1', 'title', md);
    await show(false);
    expect(current?.editor?.getText()).toContain('new text');
    await act(async () => {
      await current?.flushSave();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    await act(async () => {
      current?.setDraftTitle('renamed');
      await current?.flushSave();
    });
    expect(onSave).toHaveBeenLastCalledWith('1', 'renamed', md);
    await act(async () => {
      current?.editor?.commands.insertContentAt(1, 'visual ');
      await current?.flushSave();
    });
    const saved = onSave.mock.calls.at(-1)?.[2];
    expect(saved).toContain('visual new text');
    expect(saved).toContain('[article][1] ![pic][2]');
    expect(saved).toContain('[1]: https://example.com');
    expect(saved).toContain('[2]: https://example.com/img.jpg');
    await show(true);
    expect(current?.draftContent).toBe(saved);

    // An old save cannot authorize closing while a newer edit is still unsaved.
    const pending = Promise.withResolvers<boolean>();
    onSave.mockReturnValueOnce(pending.promise);
    await act(async () => {
      current?.setDraftContentFromSource('first edit');
      const inFlight = current?.flushSave();
      await Promise.resolve();
      current?.setDraftContentFromSource('latest edit');
      pending.resolve(true);
      expect(await inFlight).toBe(false);
    });
    expect(current?.saveStatus).toBe('dirty');
    await act(async () => {
      expect(await current?.flushSave()).toBe(true);
    });
    expect(onSave).toHaveBeenLastCalledWith('1', 'renamed', 'latest edit');
  } finally {
    await act(() => Promise.resolve(root.unmount()));
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
