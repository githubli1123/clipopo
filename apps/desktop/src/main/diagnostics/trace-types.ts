import type { ClipTraceRecord, ClipTraceStep, MediaArchiveFailureItem } from '@clipopo/shared';

export interface FailureSceneSnapshot {
  readonly finalUrl: string;
  readonly html: string;
  readonly screenshotJpeg?: Uint8Array;
}

export interface LocalClipTraceSummary {
  readonly traceId: string;
  readonly folderName: string;
  readonly folderPath: string;
  readonly taskId: string | null;
  readonly documentId: string | null;
  readonly taskKind: ClipTraceRecord['taskKind'];
  readonly outcome: ClipTraceRecord['outcome'];
  readonly domain: string;
  readonly finishedAt: string;
  readonly totalBytes: number;
  readonly hasHeavyBundle: boolean;
}

export interface DiagnosticsStorageStats {
  readonly traceCount: number;
  readonly totalBytes: number;
  readonly maxBytes: number;
  readonly rootDir: string;
}

export interface SaveClipTraceInput {
  readonly record: ClipTraceRecord;
  readonly rawHtml?: string;
  readonly screenshotJpeg?: Uint8Array;
  readonly outputMarkdown?: string;
}

export interface SavedClipTraceResult {
  readonly traceId: string;
  readonly traceDir: string;
  readonly record: ClipTraceRecord;
}

export interface ArticleCaptureTraceCallbacks {
  readonly onStep?: (step: ClipTraceStep) => void;
  readonly onFailureScene?: (scene: FailureSceneSnapshot) => void;
}

export interface MediaArchiveFailureCollector {
  readonly onMediaFailure?: (item: MediaArchiveFailureItem) => void;
}
