import { useEffect, useState } from 'react';
import type { DesktopDocDto, SyncStatusDto } from '../../../shared/ipc.js';
import {
  requireBridge,
  runEnvelopeBoolAction,
  type ClipopoAppState,
  type SaveDraft,
} from './clipopoAppActions.js';

export function useCloudReadOnly(authenticated: boolean, status: SyncStatusDto | null): boolean {
  const [offline, setOffline] = useState(() => !navigator.onLine);
  useEffect(() => {
    const disconnect = () => setOffline(true);
    const reconnect = () => setOffline(false);
    window.addEventListener('offline', disconnect);
    window.addEventListener('online', reconnect);
    return () => {
      window.removeEventListener('offline', disconnect);
      window.removeEventListener('online', reconnect);
    };
  }, []);
  return !authenticated || offline || status?.state === 'error';
}

export function acceptCurrentDocument(
  prev: DesktopDocDto | null,
  next: DesktopDocDto,
): DesktopDocDto {
  return prev?.id === next.id &&
    (prev.syncSeq ?? 0) >= (next.syncSeq ?? 0) &&
    prev.syncSeq !== undefined
    ? prev
    : next;
}

export function documentActions({
  activeDoc,
  showToast,
  refreshDocList,
  setActiveId,
  acceptDocument,
}: {
  activeDoc: DesktopDocDto | null;
  showToast: (message: string) => void;
  refreshDocList: () => Promise<void>;
  setActiveId: (id: string) => void;
  acceptDocument: (doc: DesktopDocDto) => void;
}) {
  function committed(doc: DesktopDocDto) {
    acceptDocument(doc);
    // A refresh failure must not ask the editor to repeat a committed write.
    void refreshDocList().catch(() => showToast('云端已保存，文档列表刷新失败。请重新同步。'));
  }
  const saveDraft: SaveDraft = async ({ copy, ...draft }) => {
    const bridge = requireBridge();
    const response = copy
      ? await bridge.createNote({
          title: draft.title,
          contentMd: draft.contentMd,
          tags: activeDoc?.tags ?? [],
          folderPath: activeDoc?.folderPath,
          copyFromId: draft.id,
        })
      : await bridge.updateDoc(draft);
    if (!response.ok) throw new Error(response.error.message);
    if ('conflict' in response.value) {
      committed(response.value.conflict);
    } else {
      if (copy) {
        setActiveId(response.value.id);
        showToast('草稿已另存为新笔记');
      }
      committed(response.value);
    }
    return response.value;
  };
  const updateMetadata: ClipopoAppState['updateMetadata'] = (input) =>
    runEnvelopeBoolAction(
      () => requireBridge().updateDoc(input),
      (result) => {
        if ('conflict' in result) throw new Error('文档已更改，请同步后重试。');
        committed(result);
      },
      showToast,
    );
  const rollbackDoc = (id: string) =>
    runEnvelopeBoolAction(
      () => requireBridge().rollbackDoc(id),
      (doc) => {
        committed(doc);
        showToast('已恢复上一版正文');
      },
      showToast,
    );
  return { saveDraft, updateMetadata, rollbackDoc };
}
