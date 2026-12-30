// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopDocDto } from '../../../shared/ipc.js';
import type { SaveDraft } from './clipopoAppActions.js';
import { useVersionedDraft } from './useVersionedDraft.js';
import { acceptCurrentDocument, useCloudReadOnly } from './useCloudDocuments.js';

function doc(version: number): DesktopDocDto {
  return {
    id: 'doc',
    kind: 'note',
    title: 'note',
    contentMd: 'version ' + String(version),
    sourceUrl: null,
    author: null,
    publishedAt: null,
    clipRule: null,
    tags: [],
    assetHashes: [],
    wordCount: 2,
    baseVersion: version,
    syncSeq: version,
    syncPolicy: 'cloud_sync',
    syncStatus: 'synced',
    conflictOf: null,
    createdAt: 'yesterday',
    updatedAt: 'today',
    deletedAt: null,
  };
}

describe('Versioned editor draft', () => {
  const write = vi.fn<SaveDraft>();
  let root: ReturnType<typeof createRoot>;
  let draft: ReturnType<typeof useVersionedDraft>;
  function Editor({ version }: { version: number }) {
    const readOnly = useCloudReadOnly(true, null);
    draft = useVersionedDraft(doc(version), readOnly, write);
    return null;
  }
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    write.mockReset();
    root = createRoot(document.createElement('div'));
    act(() => root.render(<Editor version={1} />));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  const save = () => draft.save('doc', 'title', 'unsaved text');
  it.each(['overwrite', 'copy'] as const)(
    'keeps the original editing version and requires an explicit %s choice',
    async (action) => {
      act(() => root.render(<Editor version={2} />));
      write.mockResolvedValueOnce({ conflict: doc(2) }).mockResolvedValueOnce(doc(3));
      await act(async () => {
        expect(await save()).toBe(false);
      });
      expect(write).toHaveBeenCalledWith({
        id: 'doc',
        title: 'title',
        contentMd: 'unsaved text',
        baseVersion: 1,
      });
      expect(draft.conflict?.baseVersion).toBe(2);
      await act(async () => {
        expect(await save()).toBe(false);
      });
      expect(write).toHaveBeenCalledTimes(1);
      await act(() => draft.resolve(action, save));
      expect(write.mock.calls[1]?.[0]).toEqual({
        id: 'doc',
        title: 'title',
        contentMd: 'unsaved text',
        baseVersion: 2,
        ...(action === 'copy' ? { copy: true } : { forceOverwrite: true }),
      });
      expect(draft.conflict).toBeNull();
    },
  );
  it('requires a new confirmation if the other device edits again while the dialog is open', async () => {
    write.mockResolvedValueOnce({ conflict: doc(2) }).mockResolvedValueOnce({ conflict: doc(3) });
    await act(async () => {
      await save();
    });
    await act(() => draft.resolve('overwrite', save));
    expect(draft.conflict?.baseVersion).toBe(3);
    expect(acceptCurrentDocument(doc(3), doc(2)).baseVersion).toBe(3);
  });
  it('does not write while offline and allows a retry after reconnect', async () => {
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    await act(async () => {
      expect(await save()).toBe(false);
    });
    expect(write).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    write.mockResolvedValue(doc(2));
    await act(async () => {
      expect(await save()).toBe(true);
    });
    expect(write).toHaveBeenCalledTimes(1);
  });
});
