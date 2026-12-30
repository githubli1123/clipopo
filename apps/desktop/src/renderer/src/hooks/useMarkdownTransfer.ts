import { useCallback, useEffect, useState } from 'react';
import type { LegacyLocalDataSummaryDto, MarkdownImportResultDto } from '../../../shared/ipc.js';

export type TransferBusyAction =
  'export' | 'import_dir' | 'import_files' | 'legacy_export' | 'legacy_clear' | null;

export interface TransferFeedback {
  readonly tone: 'success' | 'danger' | 'neutral';
  readonly message: string;
}

export interface PendingLegacyClearState {
  readonly targetDir: string;
  readonly exportedCount: number;
  readonly assetCount: number;
  readonly exportedDocIds: readonly string[];
}

export interface MarkdownTransferState {
  readonly legacySummary: LegacyLocalDataSummaryDto | null;
  readonly busyAction: TransferBusyAction;
  readonly feedback: TransferFeedback | null;
  readonly pendingLegacyClear: PendingLegacyClearState | null;
  readonly exportWorkspace: () => Promise<void>;
  readonly importFromDirectory: () => Promise<void>;
  readonly importFromFiles: () => Promise<void>;
  readonly startLegacyExportAndClear: () => Promise<void>;
  readonly confirmLegacyClear: () => Promise<void>;
  readonly cancelLegacyClear: () => void;
}

function formatImportFeedback(res: MarkdownImportResultDto): TransferFeedback {
  if (res.importedCount === 0 && res.errors.length === 0) {
    return { tone: 'neutral', message: '未找到可导入的 Markdown 文档。' };
  }
  const details: string[] = [];
  if (res.assetCount > 0) {
    details.push(`${String(res.assetCount)} 个图片附件`);
  }
  if (res.flattenedFolderCount > 0) {
    details.push(`其中 ${String(res.flattenedFolderCount)} 篇超过 3 层目录已自动归入第 3 层`);
  }
  if (res.skippedCount > 0) {
    details.push(`跳过 ${String(res.skippedCount)} 个空或非 Markdown 文件`);
  }
  if (res.errors.length > 0) {
    details.push(`${String(res.errors.length)} 篇导入失败`);
  }
  const suffix = details.length > 0 ? `（${details.join('；')}）` : '';
  return {
    tone: res.errors.length > 0 && res.importedCount === 0 ? 'danger' : 'success',
    message: `已导入 ${String(res.importedCount)} 篇 Markdown 文档${suffix}。`,
  };
}

export function useMarkdownTransfer(onDocumentsChanged?: () => void): MarkdownTransferState {
  const [legacySummary, setLegacySummary] = useState<LegacyLocalDataSummaryDto | null>(null);
  const [busyAction, setBusyAction] = useState<TransferBusyAction>(null);
  const [feedback, setFeedback] = useState<TransferFeedback | null>(null);
  const [pendingLegacyClear, setPendingLegacyClear] = useState<PendingLegacyClearState | null>(
    null,
  );

  const loadLegacySummary = useCallback(async (): Promise<void> => {
    const bridge = window.clipopoBridge;
    if (!bridge?.getLegacyLocalDataSummary) return;
    try {
      const res = await bridge.getLegacyLocalDataSummary();
      if (!res.ok) throw new Error(res.error.message);
      setLegacySummary(res.value);
    } catch (error: unknown) {
      setFeedback({
        tone: 'danger',
        message: error instanceof Error ? error.message : '读取旧版本地文档失败',
      });
    }
  }, []);

  useEffect(() => {
    void loadLegacySummary();
  }, [loadLegacySummary]);

  const exportWorkspace = useCallback(async (): Promise<void> => {
    const bridge = window.clipopoBridge;
    if (!bridge?.exportMarkdown || busyAction) return;
    setBusyAction('export');
    setFeedback(null);
    try {
      const res = await bridge.exportMarkdown({ scope: 'workspace' });
      if (!res.ok) {
        setFeedback({ tone: 'danger', message: res.error.message });
        return;
      }
      if (res.value.canceled || !res.value.targetDir) return;
      setFeedback({
        tone: 'success',
        message: `已导出 ${String(res.value.exportedCount)} 篇文档（${String(res.value.assetCount)} 个附件）至 ${res.value.targetDir}`,
      });
    } catch (error: unknown) {
      setFeedback({
        tone: 'danger',
        message: error instanceof Error ? error.message : '导出 Markdown 失败',
      });
    } finally {
      setBusyAction(null);
    }
  }, [busyAction]);

  const runImport = useCallback(
    async (mode: 'directory' | 'files'): Promise<void> => {
      const bridge = window.clipopoBridge;
      if (!bridge?.importMarkdown || busyAction) return;
      setBusyAction(mode === 'directory' ? 'import_dir' : 'import_files');
      setFeedback(null);
      try {
        const res = await bridge.importMarkdown({ mode });
        if (!res.ok) {
          setFeedback({ tone: 'danger', message: res.error.message });
          return;
        }
        if (res.value.canceled) return;
        setFeedback(formatImportFeedback(res.value));
        if (res.value.importedCount > 0) {
          onDocumentsChanged?.();
          await loadLegacySummary();
        }
      } catch (error: unknown) {
        setFeedback({
          tone: 'danger',
          message: error instanceof Error ? error.message : '导入 Markdown 失败',
        });
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, loadLegacySummary, onDocumentsChanged],
  );

  const importFromDirectory = useCallback(() => runImport('directory'), [runImport]);
  const importFromFiles = useCallback(() => runImport('files'), [runImport]);

  const startLegacyExportAndClear = useCallback(async (): Promise<void> => {
    const bridge = window.clipopoBridge;
    if (!bridge?.exportMarkdown || busyAction) return;
    setBusyAction('legacy_export');
    setFeedback(null);
    try {
      const res = await bridge.exportMarkdown({ scope: 'legacy_local' });
      if (!res.ok) {
        setFeedback({ tone: 'danger', message: res.error.message });
        return;
      }
      if (res.value.canceled || !res.value.targetDir) return;
      if (res.value.exportedCount === 0) {
        setFeedback({ tone: 'neutral', message: '当前没有需要备份的旧本地文档。' });
        await loadLegacySummary();
        return;
      }
      setPendingLegacyClear({
        targetDir: res.value.targetDir,
        exportedCount: res.value.exportedCount,
        assetCount: res.value.assetCount,
        exportedDocIds: res.value.exportedDocIds,
      });
    } catch (error: unknown) {
      setFeedback({
        tone: 'danger',
        message: error instanceof Error ? error.message : '导出旧本地数据失败，原数据未变动',
      });
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, loadLegacySummary]);

  const confirmLegacyClear = useCallback(async (): Promise<void> => {
    const bridge = window.clipopoBridge;
    if (!bridge?.clearLegacyLocalData || !pendingLegacyClear || busyAction) return;
    setBusyAction('legacy_clear');
    setFeedback(null);
    try {
      const res = await bridge.clearLegacyLocalData({
        exportedDocIds: [...pendingLegacyClear.exportedDocIds],
        verifiedTargetDir: pendingLegacyClear.targetDir,
      });
      if (!res.ok) {
        setFeedback({ tone: 'danger', message: res.error.message });
        return;
      }
      const freedMb = (res.value.freedBytes / (1024 * 1024)).toFixed(2);
      setPendingLegacyClear(null);
      setFeedback({
        tone: 'success',
        message: `已清空 ${String(res.value.deletedDocCount)} 篇旧本地记录并释放 ${freedMb} MB 缓存，备份保留在 ${pendingLegacyClear.targetDir}`,
      });
      await loadLegacySummary();
      onDocumentsChanged?.();
    } catch (error: unknown) {
      setFeedback({
        tone: 'danger',
        message: error instanceof Error ? error.message : '清空旧本地数据失败',
      });
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, loadLegacySummary, onDocumentsChanged, pendingLegacyClear]);

  const cancelLegacyClear = useCallback(() => {
    if (pendingLegacyClear) {
      setFeedback({
        tone: 'neutral',
        message: `已导出 ${String(pendingLegacyClear.exportedCount)} 篇旧本地文档至 ${pendingLegacyClear.targetDir}，应用内原记录保持未清空。`,
      });
    }
    setPendingLegacyClear(null);
  }, [pendingLegacyClear]);

  return {
    legacySummary,
    busyAction,
    feedback,
    pendingLegacyClear,
    exportWorkspace,
    importFromDirectory,
    importFromFiles,
    startLegacyExportAndClear,
    confirmLegacyClear,
    cancelLegacyClear,
  };
}
