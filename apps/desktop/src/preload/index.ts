import { parseSystemHealthEnvelope, ToolchainStatusSchema } from '@clipopo/shared';
import { contextBridge, ipcRenderer } from 'electron';
import { z } from 'zod';
import {
  BrowserTabsStateSchema,
  BROWSER_TAB_STATE_PUSH_CHANNEL,
} from '../shared/browser-tabs-ipc.js';
import {
  AiTestConnectionResultSchema,
  BlobsIngestImageResultSchema,
  BrowserClearCookiesResultSchema,
  BrowserCookieSiteSchema,
  CleanupBlobsResultSchema,
  ClearTranscriptCacheResultSchema,
  ClipEnqueueResultSchema,
  ClipProgressEventSchema,
  ClipQueueUpdateEventSchema,
  ClipTaskDtoSchema,
  DesktopAuthStateSchema,
  DesktopDocDtoSchema,
  DesktopDocSummaryDtoSchema,
  DesktopSettingsDtoSchema,
  DiagnosticsClearResultSchema,
  DiagnosticsStatusDtoSchema,
  DiagnosticsTraceNullableSchema,
  IPC_CHANNELS,
  MirrorAllResultSchema,
  parseAckEnvelope,
  parseTypedEnvelope,
  PickMirrorDirResultSchema,
  SavedAuthProfileDtoSchema,
  SyncRunSummarySchema,
  SyncStatusDtoSchema,
  TranscriptCacheStatsSchema,
  VideoEnqueueLocalResultSchema,
  VideoJobDtoSchema,
  VideoPickFilesResultSchema,
  VideoQueueUpdateEventSchema,
  VideoSettingsDtoSchema,
  type ClipopoDesktopBridge,
} from '../shared/ipc.js';
import { updaterBridgeMethods } from './updater-bridge.js';

const bridge: ClipopoDesktopBridge = {
  getHealth: async () =>
    parseSystemHealthEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.SYSTEM_HEALTH)),
  reportClientError: async (report) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.LOG_CLIENT_ERROR, report)),
  listDocs: async (input) =>
    parseTypedEnvelope(
      z.array(DesktopDocSummaryDtoSchema),
      await ipcRenderer.invoke(IPC_CHANNELS.DOCS_LIST, input),
    ),
  getDoc: async (id) =>
    parseTypedEnvelope(
      DesktopDocDtoSchema.nullable(),
      await ipcRenderer.invoke(IPC_CHANNELS.DOCS_GET, { id }),
    ),
  createNote: async (input) =>
    parseTypedEnvelope(
      DesktopDocDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.DOCS_CREATE_NOTE, input),
    ),
  updateDoc: async (input) =>
    parseTypedEnvelope(
      DesktopDocDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.DOCS_UPDATE, input),
    ),
  setDocSyncPolicy: async (input) =>
    parseTypedEnvelope(
      DesktopDocDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.DOCS_SET_SYNC_POLICY, input),
    ),
  deleteDoc: async (id) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.DOCS_DELETE, { id })),
  clipUrl: async (input) =>
    parseTypedEnvelope(
      DesktopDocDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.CLIP_START, input),
    ),
  cancelClip: async () => parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.CLIP_CANCEL)),
  onClipProgress: (listener) => {
    const handler = (_event: unknown, payload: unknown): void => {
      const parsed = ClipProgressEventSchema.safeParse(payload);
      if (parsed.success) {
        listener(parsed.data);
      }
    };
    ipcRenderer.on(IPC_CHANNELS.CLIP_PROGRESS, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.CLIP_PROGRESS, handler);
    };
  },
  enqueueClips: async (input) =>
    parseTypedEnvelope(
      ClipEnqueueResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.CLIP_ENQUEUE, input),
    ),
  listClipTasks: async () =>
    parseTypedEnvelope(
      z.array(ClipTaskDtoSchema),
      await ipcRenderer.invoke(IPC_CHANNELS.CLIP_LIST_TASKS),
    ),
  cancelClipTask: async (taskId) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.CLIP_CANCEL_TASK, { taskId })),
  retryClipTask: async (taskId) =>
    parseTypedEnvelope(
      ClipTaskDtoSchema.nullable(),
      await ipcRenderer.invoke(IPC_CHANNELS.CLIP_RETRY_TASK, { taskId }),
    ),
  dismissClipTask: async (taskId) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.CLIP_DISMISS_TASK, { taskId })),
  onClipQueueUpdate: (listener) => {
    const handler = (_event: unknown, payload: unknown): void => {
      const parsed = ClipQueueUpdateEventSchema.safeParse(payload);
      if (parsed.success) {
        listener(parsed.data);
      }
    };
    ipcRenderer.on(IPC_CHANNELS.CLIP_QUEUE_UPDATE, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.CLIP_QUEUE_UPDATE, handler);
    };
  },
  getAuthState: async () =>
    parseTypedEnvelope(
      DesktopAuthStateSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.AUTH_GET_SESSION),
    ),
  register: async (input) =>
    parseTypedEnvelope(
      DesktopAuthStateSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.AUTH_REGISTER, input),
    ),
  login: async (input) =>
    parseTypedEnvelope(
      DesktopAuthStateSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.AUTH_LOGIN, input),
    ),
  logout: async () => parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.AUTH_LOGOUT)),
  listAuthProfiles: async () =>
    parseTypedEnvelope(
      z.array(SavedAuthProfileDtoSchema),
      await ipcRenderer.invoke(IPC_CHANNELS.AUTH_LIST_PROFILES),
    ),
  loginWithProfile: async (profileId) =>
    parseTypedEnvelope(
      DesktopAuthStateSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.AUTH_LOGIN_PROFILE, { profileId }),
    ),
  deleteAuthProfile: async (profileId) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.AUTH_DELETE_PROFILE, { profileId })),
  syncNow: async () =>
    parseTypedEnvelope(SyncRunSummarySchema, await ipcRenderer.invoke(IPC_CHANNELS.SYNC_NOW)),
  getSyncStatus: async () =>
    parseTypedEnvelope(SyncStatusDtoSchema, await ipcRenderer.invoke(IPC_CHANNELS.SYNC_GET_STATUS)),
  getSettings: async () =>
    parseTypedEnvelope(
      DesktopSettingsDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
    ),
  setDefaultSyncPolicy: async (defaultSyncPolicy) =>
    parseTypedEnvelope(
      DesktopSettingsDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET_DEFAULT_SYNC_POLICY, {
        defaultSyncPolicy,
      }),
    ),
  setMirrorConfig: async (input) =>
    parseTypedEnvelope(
      DesktopSettingsDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SET_MIRROR_CONFIG, input),
    ),
  pickMirrorDir: async () =>
    parseTypedEnvelope(
      PickMirrorDirResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_PICK_MIRROR_DIR),
    ),
  mirrorAll: async () =>
    parseTypedEnvelope(
      MirrorAllResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_MIRROR_ALL),
    ),
  cleanupOrphanBlobs: async () =>
    parseTypedEnvelope(
      CleanupBlobsResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_CLEANUP_ORPHAN_BLOBS),
    ),
  ingestImage: async (input) =>
    parseTypedEnvelope(
      BlobsIngestImageResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.BLOBS_INGEST_IMAGE, input),
    ),
  pickLocalVideoFiles: async () =>
    parseTypedEnvelope(
      VideoPickFilesResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_PICK_LOCAL_FILES),
    ),
  enqueueLocalVideos: async (input) =>
    parseTypedEnvelope(
      VideoEnqueueLocalResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_ENQUEUE_LOCAL, input),
    ),
  enqueueVideoUrls: async (input) =>
    parseTypedEnvelope(
      VideoEnqueueLocalResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_ENQUEUE_URLS, input),
    ),
  archiveVideoMedia: async (input) =>
    parseTypedEnvelope(
      VideoJobDtoSchema.nullable(),
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_ARCHIVE_MEDIA, input),
    ),
  releaseVideoMedia: async (input) =>
    parseTypedEnvelope(
      DesktopDocDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_RELEASE_MEDIA, input),
    ),
  attachLocalVideoMedia: async (input) =>
    parseTypedEnvelope(
      DesktopDocDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_ATTACH_LOCAL_MEDIA, input),
    ),
  regenerateVideoNote: async (input) =>
    parseTypedEnvelope(
      VideoJobDtoSchema.nullable(),
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_REGENERATE_NOTE, input),
    ),
  listVideoJobs: async () =>
    parseTypedEnvelope(
      z.array(VideoJobDtoSchema),
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_LIST_JOBS),
    ),
  cancelVideoJob: async (jobId) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_CANCEL_JOB, { jobId })),
  retryVideoJob: async (jobId) =>
    parseTypedEnvelope(
      VideoJobDtoSchema.nullable(),
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_RETRY_JOB, { jobId }),
    ),
  dismissVideoJob: async (jobId) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_DISMISS_JOB, { jobId })),
  onVideoQueueUpdate: (listener) => {
    const handler = (_event: unknown, payload: unknown): void => {
      const parsed = VideoQueueUpdateEventSchema.safeParse(payload);
      if (parsed.success) {
        listener(parsed.data);
      }
    };
    ipcRenderer.on(IPC_CHANNELS.VIDEO_QUEUE_UPDATE, handler);
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.VIDEO_QUEUE_UPDATE, handler);
    };
  },
  getVideoSettings: async () =>
    parseTypedEnvelope(
      VideoSettingsDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_GET_SETTINGS),
    ),
  updateVideoSettings: async (input) =>
    parseTypedEnvelope(
      VideoSettingsDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_UPDATE_SETTINGS, input),
    ),
  probeVideoToolchain: async () =>
    parseTypedEnvelope(
      ToolchainStatusSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_PROBE_TOOLCHAIN),
    ),
  testAiConnection: async (input) =>
    parseTypedEnvelope(
      AiTestConnectionResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_TEST_AI_CONNECTION, input),
    ),
  getTranscriptCacheStats: async () =>
    parseTypedEnvelope(
      TranscriptCacheStatsSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_GET_TRANSCRIPT_CACHE_STATS),
    ),
  clearTranscriptCache: async () =>
    parseTypedEnvelope(
      ClearTranscriptCacheResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.VIDEO_CLEAR_TRANSCRIPT_CACHE),
    ),
  listBrowserCookieSites: async () =>
    parseTypedEnvelope(
      z.array(BrowserCookieSiteSchema),
      await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_LIST_COOKIE_SITES),
    ),
  openBrowserWindow: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_OPEN_WINDOW, input)),
  clearBrowserCookies: async (input) =>
    parseTypedEnvelope(
      BrowserClearCookiesResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CLEAR_COOKIES, input),
    ),
  browserTabsOpen: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_TAB_OPEN, input)),
  browserTabsState: async () =>
    parseTypedEnvelope(
      BrowserTabsStateSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_TAB_STATE),
    ),
  browserTabsNavigate: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_TAB_NAVIGATE, input)),
  browserTabsActivate: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_TAB_ACTIVATE, input)),
  browserTabsClose: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_TAB_CLOSE, input)),
  browserTabsAction: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.BROWSER_TAB_ACTION, input)),
  onBrowserTabsStatePush: (listener) => {
    const handler = (_event: unknown, payload: unknown): void => {
      const parsed = BrowserTabsStateSchema.safeParse(payload);
      if (parsed.success) {
        listener(parsed.data);
      }
    };
    ipcRenderer.on(BROWSER_TAB_STATE_PUSH_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(BROWSER_TAB_STATE_PUSH_CHANNEL, handler);
    };
  },
  getDiagnosticsStatus: async () =>
    parseTypedEnvelope(
      DiagnosticsStatusDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_GET_STATUS),
    ),
  setDiagnosticsUpload: async (input) =>
    parseTypedEnvelope(
      DiagnosticsStatusDtoSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_SET_UPLOAD, input),
    ),
  getDiagnosticTrace: async (query) =>
    parseTypedEnvelope(
      DiagnosticsTraceNullableSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_GET_TRACE, query),
    ),
  openDiagnosticsDir: async (input) =>
    parseAckEnvelope(await ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_OPEN_DIR, input)),
  clearDiagnostics: async () =>
    parseTypedEnvelope(
      DiagnosticsClearResultSchema,
      await ipcRenderer.invoke(IPC_CHANNELS.DIAGNOSTICS_CLEAR),
    ),
  ...updaterBridgeMethods,
};

contextBridge.exposeInMainWorld('clipopoBridge', bridge);
