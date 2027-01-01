import { z } from 'zod';
import { DEFAULT_VIDEO_SAFETY_VALVES } from './video-routing.js';

export {
  buildPlatformTimestampUrl,
  classifyClipUrl,
  DEFAULT_VIDEO_SAFETY_VALVES,
  evaluateVideoAutoArchive,
  formatVideoTimestamp,
  formatVideoTimestampLink,
  isXiaohongshuPostUrl,
  isXiaohongshuVideoPost,
  normalizeBilibiliVideoUrl,
  parseVideoTimestampHash,
  type ClipUrlRouteResult,
  type VideoAutoArchiveAction,
  type VideoAutoArchiveDecision,
  type VideoAutoArchiveInput,
} from './video-routing.js';

export const VideoPlatformSchema = z.enum([
  'local',
  'bilibili',
  'youtube',
  'vimeo',
  'douyin',
  'xiaohongshu',
  'xiaoyuzhou',
  'generic',
]);

export type VideoPlatform = z.infer<typeof VideoPlatformSchema>;

export const VideoPresetSchema = z.enum(['lightweight', 'notes_only', 'full_archive']);

export type VideoPreset = z.infer<typeof VideoPresetSchema>;

export const VideoQualityCapSchema = z.enum(['720p', '1080p', 'best']);

export type VideoQualityCap = z.infer<typeof VideoQualityCapSchema>;

export const VideoNoteStyleSchema = z.enum(['concise', 'detailed', 'timeline']);

export type VideoNoteStyle = z.infer<typeof VideoNoteStyleSchema>;

export const VideoTranscriptSourceSchema = z.enum(['platform_subtitle', 'asr', 'none']);

export type VideoTranscriptSource = z.infer<typeof VideoTranscriptSourceSchema>;

export const VideoTranscriptSegmentSchema = z.object({
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative(),
  text: z.string().min(1),
});

export type VideoTranscriptSegment = z.infer<typeof VideoTranscriptSegmentSchema>;

export const VideoSafetyValvesSchema = z.object({
  qualityCap: VideoQualityCapSchema.default(DEFAULT_VIDEO_SAFETY_VALVES.qualityCap),
  maxAutoArchiveBytes: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_VIDEO_SAFETY_VALVES.maxAutoArchiveBytes),
  maxAutoArchiveDurationSec: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_VIDEO_SAFETY_VALVES.maxAutoArchiveDurationSec),
  multiVideoAutoArchiveThreshold: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_VIDEO_SAFETY_VALVES.multiVideoAutoArchiveThreshold),
  decorativeMaxDurationSec: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_VIDEO_SAFETY_VALVES.decorativeMaxDurationSec),
});

export type VideoSafetyValves = z.infer<typeof VideoSafetyValvesSchema>;

export const VideoClipSettingsSchema = z.object({
  preset: VideoPresetSchema.default('full_archive'),
  noteStyle: VideoNoteStyleSchema.default('concise'),
  safetyValves: VideoSafetyValvesSchema.default(() => ({ ...DEFAULT_VIDEO_SAFETY_VALVES })),
});

export type VideoClipSettings = z.infer<typeof VideoClipSettingsSchema>;

export const ExternalToolNameSchema = z.enum(['ffmpeg', 'ffprobe', 'yt-dlp', 'js-runtime']);

export type ExternalToolName = z.infer<typeof ExternalToolNameSchema>;

export const ToolchainSourceSchema = z.enum([
  'override',
  'user_data',
  'bundled',
  'path',
  'missing',
]);

export type ToolchainSource = z.infer<typeof ToolchainSourceSchema>;

export const ToolProbeStatusSchema = z.object({
  tool: ExternalToolNameSchema,
  ready: z.boolean(),
  source: ToolchainSourceSchema,
  path: z.string().min(1).optional(),
  version: z.string().min(1).optional(),
});

export type ToolProbeStatus = z.infer<typeof ToolProbeStatusSchema>;

export const ToolchainStatusSchema = z.object({
  ffmpeg: ToolProbeStatusSchema,
  ffprobe: ToolProbeStatusSchema,
  ytdlp: ToolProbeStatusSchema,
  jsRuntime: ToolProbeStatusSchema,
});

export type ToolchainStatus = z.infer<typeof ToolchainStatusSchema>;
