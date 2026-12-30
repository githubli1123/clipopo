import {
  createResultEnvelopeSchema,
  type ClipTraceRecord,
  type EffectiveSyncPolicy,
  type ResultEnvelope,
  type SyncPolicy,
  type SystemHealth,
  type ToolchainStatus,
} from '@clipopo/shared';
import { z } from 'zod';
import type {
  BrowserClearCookiesInput,
  BrowserClearCookiesResult,
  BrowserCookieSite,
  BrowserOpenWindowInput,
} from './browser-ipc-schemas.js';
import {
  BROWSER_TAB_ACTION_CHANNEL,
  BROWSER_TAB_ACTIVATE_CHANNEL,
  BROWSER_TAB_CLOSE_CHANNEL,
  BROWSER_TAB_NAVIGATE_CHANNEL,
  BROWSER_TAB_OPEN_CHANNEL,
  BROWSER_TAB_STATE_CHANNEL,
  type BrowserTabActionInput,
  type BrowserTabActivateInput,
  type BrowserTabCloseInput,
  type BrowserTabNavigateInput,
  type BrowserTabOpenInput,
  type BrowserTabsState,
} from './browser-tabs-ipc.js';
import type {
  ClipEnqueueInput,
  ClipEnqueueResult,
  ClipQueueUpdateEvent,
  ClipReparseInput,
  ClipTaskDto,
} from './clip-queue-schemas.js';
import type {
  DiagnosticsClearResult,
  DiagnosticsOpenDirInput,
  DiagnosticsSetUploadInput,
  DiagnosticsStatusDto,
  DiagnosticsTraceQuery,
} from './diagnostics-ipc-schemas.js';
import type {
  AuthLoginInput,
  AuthRegisterInput,
  BlobsIngestImageInput,
  BlobsIngestImageResult,
  CleanupBlobsResult,
  ClipProgressEvent,
  ClipStartInput,
  DesktopAuthState,
  DesktopDocDto,
  DesktopDocSummaryDto,
  DesktopSettingsDto,
  DocsCreateNoteInput,
  DocsListInput,
  DocsSetSyncPolicyInput,
  DocsUpdateInput,
  MirrorAllResult,
  PickMirrorDirResult,
  SavedAuthProfileDto,
  SettingsSetMirrorConfigInput,
  SyncRunSummaryDto,
  SyncStatusDto,
} from './ipc-schemas.js';
import type {
  ClearLegacyLocalInput,
  ExportMarkdownInput,
  ImportMarkdownInput,
  LegacyLocalClearResultDto,
  LegacyLocalDataSummaryDto,
  MarkdownExportResultDto,
  MarkdownImportResultDto,
} from './transfer-ipc-schemas.js';
import type { ApplyUpdateResult, AppUpdateStatusDto } from './updater-ipc-schemas.js';
import type {
  AiTestConnectionInput,
  AiTestConnectionResult,
  ClearTranscriptCacheResult,
  TranscriptCacheStats,
  VideoAttachLocalMediaInput,
  VideoEnqueueLocalInput,
  VideoEnqueueLocalResult,
  VideoEnqueueUrlsInput,
  VideoJobDto,
  VideoMediaActionInput,
  VideoPickFilesResult,
  VideoQueueUpdateEvent,
  VideoRegenerateNoteInput,
  VideoSettingsDto,
  VideoUpdateSettingsInput,
} from './video-ipc-schemas.js';

export * from './browser-ipc-schemas.js';
export * from './clip-queue-schemas.js';
export * from './clip-urls.js';
export * from './diagnostics-ipc-schemas.js';
export * from './ipc-schemas.js';
export * from './transfer-ipc-schemas.js';
export * from './updater-ipc-schemas.js';
export * from './video-ipc-schemas.js';

export const IPC_CHANNELS = {
  SYSTEM_HEALTH: 'clipopo:system:health',
  LOG_CLIENT_ERROR: 'clipopo:log:client-error',
  DOCS_LIST: 'clipopo:docs:list',
  DOCS_GET: 'clipopo:docs:get',
  DOCS_CREATE_NOTE: 'clipopo:docs:create-note',
  DOCS_UPDATE: 'clipopo:docs:update',
  DOCS_SET_SYNC_POLICY: 'clipopo:docs:set-sync-policy',
  DOCS_DELETE: 'clipopo:docs:delete',
  CLIP_START: 'clipopo:clip:start',
  CLIP_CANCEL: 'clipopo:clip:cancel',
  CLIP_PROGRESS: 'clipopo:clip:progress',
  CLIP_ENQUEUE: 'clipopo:clip:enqueue',
  CLIP_REPARSE_DOC: 'clipopo:clip:reparse-doc',
  CLIP_LIST_TASKS: 'clipopo:clip:list-tasks',
  CLIP_CANCEL_TASK: 'clipopo:clip:cancel-task',
  CLIP_RETRY_TASK: 'clipopo:clip:retry-task',
  CLIP_DISMISS_TASK: 'clipopo:clip:dismiss-task',
  CLIP_QUEUE_UPDATE: 'clipopo:clip:queue-update',
  AUTH_GET_SESSION: 'clipopo:auth:get-session',
  AUTH_REGISTER: 'clipopo:auth:register',
  AUTH_LOGIN: 'clipopo:auth:login',
  AUTH_LOGOUT: 'clipopo:auth:logout',
  AUTH_LIST_PROFILES: 'clipopo:auth:list-profiles',
  AUTH_LOGIN_PROFILE: 'clipopo:auth:login-profile',
  AUTH_DELETE_PROFILE: 'clipopo:auth:delete-profile',
  SYNC_NOW: 'clipopo:sync:now',
  SYNC_GET_STATUS: 'clipopo:sync:get-status',
  SETTINGS_GET: 'clipopo:settings:get',
  SETTINGS_SET_DEFAULT_SYNC_POLICY: 'clipopo:settings:set-default-sync-policy',
  SETTINGS_SET_MIRROR_CONFIG: 'clipopo:settings:set-mirror-config',
  SETTINGS_PICK_MIRROR_DIR: 'clipopo:settings:pick-mirror-dir',
  SETTINGS_MIRROR_ALL: 'clipopo:settings:mirror-all',
  SETTINGS_CLEANUP_ORPHAN_BLOBS: 'clipopo:settings:cleanup-orphan-blobs',
  BLOBS_INGEST_IMAGE: 'clipopo:blobs:ingest-image',
  VIDEO_PICK_LOCAL_FILES: 'clipopo:video:pick-local-files',
  VIDEO_ENQUEUE_LOCAL: 'clipopo:video:enqueue-local',
  VIDEO_ENQUEUE_URLS: 'clipopo:video:enqueue-urls',
  VIDEO_ARCHIVE_MEDIA: 'clipopo:video:archive-media',
  VIDEO_RELEASE_MEDIA: 'clipopo:video:release-media',
  VIDEO_ATTACH_LOCAL_MEDIA: 'clipopo:video:attach-local-media',
  VIDEO_REGENERATE_NOTE: 'clipopo:video:regenerate-note',
  VIDEO_LIST_JOBS: 'clipopo:video:list-jobs',
  VIDEO_CANCEL_JOB: 'clipopo:video:cancel-job',
  VIDEO_RETRY_JOB: 'clipopo:video:retry-job',
  VIDEO_DISMISS_JOB: 'clipopo:video:dismiss-job',
  VIDEO_QUEUE_UPDATE: 'clipopo:video:queue-update',
  VIDEO_GET_SETTINGS: 'clipopo:video:get-settings',
  VIDEO_UPDATE_SETTINGS: 'clipopo:video:update-settings',
  VIDEO_PROBE_TOOLCHAIN: 'clipopo:video:probe-toolchain',
  VIDEO_TEST_AI_CONNECTION: 'clipopo:video:test-ai-connection',
  VIDEO_GET_TRANSCRIPT_CACHE_STATS: 'clipopo:video:get-transcript-cache-stats',
  VIDEO_CLEAR_TRANSCRIPT_CACHE: 'clipopo:video:clear-transcript-cache',
  BROWSER_LIST_COOKIE_SITES: 'clipopo:browser:list-cookie-sites',
  BROWSER_OPEN_WINDOW: 'clipopo:browser:open-window',
  BROWSER_CLEAR_COOKIES: 'clipopo:browser:clear-cookies',
  BROWSER_TAB_OPEN: BROWSER_TAB_OPEN_CHANNEL,
  BROWSER_TAB_STATE: BROWSER_TAB_STATE_CHANNEL,
  BROWSER_TAB_NAVIGATE: BROWSER_TAB_NAVIGATE_CHANNEL,
  BROWSER_TAB_ACTIVATE: BROWSER_TAB_ACTIVATE_CHANNEL,
  BROWSER_TAB_CLOSE: BROWSER_TAB_CLOSE_CHANNEL,
  BROWSER_TAB_ACTION: BROWSER_TAB_ACTION_CHANNEL,
  DIAGNOSTICS_GET_STATUS: 'clipopo:diagnostics:get-status',
  DIAGNOSTICS_SET_UPLOAD: 'clipopo:diagnostics:set-upload',
  DIAGNOSTICS_GET_TRACE: 'clipopo:diagnostics:get-trace',
  DIAGNOSTICS_OPEN_DIR: 'clipopo:diagnostics:open-dir',
  DIAGNOSTICS_CLEAR: 'clipopo:diagnostics:clear',
  UPDATER_GET_STATUS: 'clipopo:updater:get-status',
  UPDATER_APPLY: 'clipopo:updater:apply',
  UPDATER_STATUS_PUSH: 'clipopo:updater:status-push',
  TRANSFER_GET_LEGACY_SUMMARY: 'clipopo:transfer:get-legacy-summary',
  TRANSFER_EXPORT_MARKDOWN: 'clipopo:transfer:export-markdown',
  TRANSFER_CLEAR_LEGACY_LOCAL: 'clipopo:transfer:clear-legacy-local',
  TRANSFER_IMPORT_MARKDOWN: 'clipopo:transfer:import-markdown',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

export const EmptyIpcInputSchema = z.undefined();

export const ClientErrorReportSchema = z.object({
  source: z.enum(['error-boundary', 'window-error', 'unhandled-rejection']),
  message: z.string().min(1).max(2000),
  stack: z.string().max(8000).optional(),
  componentStack: z.string().max(8000).optional(),
});

export type ClientErrorReport = z.infer<typeof ClientErrorReportSchema>;

export const AckSchema = z.object({
  accepted: z.literal(true),
});

export type Ack = z.infer<typeof AckSchema>;

export const AckEnvelopeSchema = createResultEnvelopeSchema(AckSchema);

export function parseAckEnvelope(input: unknown): ResultEnvelope<Ack> {
  return AckEnvelopeSchema.parse(input);
}

export interface ClipopoDesktopBridge {
  getHealth(): Promise<ResultEnvelope<SystemHealth>>;
  reportClientError(report: ClientErrorReport): Promise<ResultEnvelope<Ack>>;
  listDocs(input?: DocsListInput): Promise<ResultEnvelope<DesktopDocSummaryDto[]>>;
  getDoc(id: string): Promise<ResultEnvelope<DesktopDocDto | null>>;
  createNote(input: DocsCreateNoteInput): Promise<ResultEnvelope<DesktopDocDto>>;
  updateDoc(input: DocsUpdateInput): Promise<ResultEnvelope<DesktopDocDto>>;
  setDocSyncPolicy(
    input: DocsSetSyncPolicyInput & { syncPolicy: SyncPolicy },
  ): Promise<ResultEnvelope<DesktopDocDto>>;
  deleteDoc(id: string): Promise<ResultEnvelope<Ack>>;
  clipUrl(input: ClipStartInput): Promise<ResultEnvelope<DesktopDocDto>>;
  cancelClip?(): Promise<ResultEnvelope<Ack>>;
  onClipProgress?(listener: (event: ClipProgressEvent) => void): () => void;
  enqueueClips(input: ClipEnqueueInput): Promise<ResultEnvelope<ClipEnqueueResult>>;
  reparseArticleDoc?(input: ClipReparseInput): Promise<ResultEnvelope<ClipTaskDto | null>>;
  listClipTasks(): Promise<ResultEnvelope<ClipTaskDto[]>>;
  cancelClipTask(taskId: string): Promise<ResultEnvelope<Ack>>;
  retryClipTask(taskId: string): Promise<ResultEnvelope<ClipTaskDto | null>>;
  dismissClipTask(taskId: string): Promise<ResultEnvelope<Ack>>;
  onClipQueueUpdate(listener: (event: ClipQueueUpdateEvent) => void): () => void;
  getAuthState(): Promise<ResultEnvelope<DesktopAuthState>>;
  register(input: AuthRegisterInput): Promise<ResultEnvelope<DesktopAuthState>>;
  login(input: AuthLoginInput): Promise<ResultEnvelope<DesktopAuthState>>;
  logout(): Promise<ResultEnvelope<Ack>>;
  listAuthProfiles(): Promise<ResultEnvelope<SavedAuthProfileDto[]>>;
  loginWithProfile(profileId: string): Promise<ResultEnvelope<DesktopAuthState>>;
  deleteAuthProfile(profileId: string): Promise<ResultEnvelope<Ack>>;
  syncNow(): Promise<ResultEnvelope<SyncRunSummaryDto>>;
  getSyncStatus(): Promise<ResultEnvelope<SyncStatusDto>>;
  getSettings(): Promise<ResultEnvelope<DesktopSettingsDto>>;
  setDefaultSyncPolicy(policy: EffectiveSyncPolicy): Promise<ResultEnvelope<DesktopSettingsDto>>;
  setMirrorConfig(input: SettingsSetMirrorConfigInput): Promise<ResultEnvelope<DesktopSettingsDto>>;
  pickMirrorDir(): Promise<ResultEnvelope<PickMirrorDirResult>>;
  mirrorAll(): Promise<ResultEnvelope<MirrorAllResult>>;
  cleanupOrphanBlobs(): Promise<ResultEnvelope<CleanupBlobsResult>>;
  ingestImage(input: BlobsIngestImageInput): Promise<ResultEnvelope<BlobsIngestImageResult>>;
  pickLocalVideoFiles(): Promise<ResultEnvelope<VideoPickFilesResult>>;
  enqueueLocalVideos(
    input: VideoEnqueueLocalInput,
  ): Promise<ResultEnvelope<VideoEnqueueLocalResult>>;
  enqueueVideoUrls(input: VideoEnqueueUrlsInput): Promise<ResultEnvelope<VideoEnqueueLocalResult>>;
  archiveVideoMedia(input: VideoMediaActionInput): Promise<ResultEnvelope<VideoJobDto | null>>;
  releaseVideoMedia(input: VideoMediaActionInput): Promise<ResultEnvelope<DesktopDocDto>>;
  attachLocalVideoMedia(input: VideoAttachLocalMediaInput): Promise<ResultEnvelope<DesktopDocDto>>;
  regenerateVideoNote(input: VideoRegenerateNoteInput): Promise<ResultEnvelope<VideoJobDto | null>>;
  listVideoJobs(): Promise<ResultEnvelope<VideoJobDto[]>>;
  cancelVideoJob(jobId: string): Promise<ResultEnvelope<Ack>>;
  retryVideoJob(jobId: string): Promise<ResultEnvelope<VideoJobDto | null>>;
  dismissVideoJob(jobId: string): Promise<ResultEnvelope<Ack>>;
  onVideoQueueUpdate(listener: (event: VideoQueueUpdateEvent) => void): () => void;
  getVideoSettings(): Promise<ResultEnvelope<VideoSettingsDto>>;
  updateVideoSettings(input: VideoUpdateSettingsInput): Promise<ResultEnvelope<VideoSettingsDto>>;
  probeVideoToolchain(): Promise<ResultEnvelope<ToolchainStatus>>;
  testAiConnection(input: AiTestConnectionInput): Promise<ResultEnvelope<AiTestConnectionResult>>;
  getTranscriptCacheStats(): Promise<ResultEnvelope<TranscriptCacheStats>>;
  clearTranscriptCache(): Promise<ResultEnvelope<ClearTranscriptCacheResult>>;
  listBrowserCookieSites(): Promise<ResultEnvelope<BrowserCookieSite[]>>;
  openBrowserWindow(input: BrowserOpenWindowInput): Promise<ResultEnvelope<Ack>>;
  clearBrowserCookies(
    input: BrowserClearCookiesInput,
  ): Promise<ResultEnvelope<BrowserClearCookiesResult>>;
  browserTabsOpen(input: BrowserTabOpenInput): Promise<ResultEnvelope<Ack>>;
  browserTabsState(): Promise<ResultEnvelope<BrowserTabsState>>;
  browserTabsNavigate(input: BrowserTabNavigateInput): Promise<ResultEnvelope<Ack>>;
  browserTabsActivate(input: BrowserTabActivateInput): Promise<ResultEnvelope<Ack>>;
  browserTabsClose(input: BrowserTabCloseInput): Promise<ResultEnvelope<Ack>>;
  browserTabsAction(input: BrowserTabActionInput): Promise<ResultEnvelope<Ack>>;
  onBrowserTabsStatePush(listener: (state: BrowserTabsState) => void): () => void;
  getDiagnosticsStatus?(): Promise<ResultEnvelope<DiagnosticsStatusDto>>;
  setDiagnosticsUpload?(
    input: DiagnosticsSetUploadInput,
  ): Promise<ResultEnvelope<DiagnosticsStatusDto>>;
  getDiagnosticTrace?(
    query: DiagnosticsTraceQuery,
  ): Promise<ResultEnvelope<ClipTraceRecord | null>>;
  openDiagnosticsDir?(input?: DiagnosticsOpenDirInput): Promise<ResultEnvelope<Ack>>;
  clearDiagnostics?(): Promise<ResultEnvelope<DiagnosticsClearResult>>;
  getAppUpdateStatus?(): Promise<ResultEnvelope<AppUpdateStatusDto>>;
  applyAppUpdate?(): Promise<ResultEnvelope<ApplyUpdateResult>>;
  onAppUpdateStatus?(listener: (status: AppUpdateStatusDto) => void): () => void;
  getLegacyLocalDataSummary?(): Promise<ResultEnvelope<LegacyLocalDataSummaryDto>>;
  exportMarkdown?(input: ExportMarkdownInput): Promise<ResultEnvelope<MarkdownExportResultDto>>;
  clearLegacyLocalData?(
    input: ClearLegacyLocalInput,
  ): Promise<ResultEnvelope<LegacyLocalClearResultDto>>;
  importMarkdown?(input: ImportMarkdownInput): Promise<ResultEnvelope<MarkdownImportResultDto>>;
}
