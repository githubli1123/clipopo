import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  MAX_CLOUD_BLOB_BYTES,
  VideoAnalysisInputSchema,
  videoNoteMaterials,
  throwAppError,
  toAppException,
  type VideoAnalysisInput,
  type BlobHash,
  type MediaAsset,
} from '@clipopo/shared';
import type { AnalyzeVideo } from '../../shared/ipc.js';
import type { LocalStore } from '../db/local-store.js';
import type { LocalDocument } from '../db/types.js';
import type { CasBlobStore } from '../storage/cas-blob-store.js';
import type { CloudBlobResolver } from '../storage/cloud-blob-resolver.js';
import type { ClipJobsClient, ClipJobAccount } from '../sync/clip-jobs-client.js';
import type { CloudApiClient } from '../sync/cloud-client.js';
import type { ClipQueueService } from '../clip/clip-queue-service.js';
import type { FfmpegService } from './ffmpeg-service.js';
import { previewTimestamps } from './video-keyframes.js';

type FilePart = VideoAnalysisInput['audio'][number];
interface AnalysisDeps {
  localStore: Pick<
    LocalStore,
    'requireAuthSession' | 'workspaceSignal' | 'getDocument' | 'getCloudDocument'
  >;
  casStore: Pick<CasBlobStore, 'getExistingBlobFilePath'>;
  cloudClient: Pick<CloudApiClient, 'checkBlobs' | 'uploadBlob'>;
  cloudBlobResolver: Pick<CloudBlobResolver, 'ensureLocal'>;
  client: Pick<ClipJobsClient, 'estimateVideo' | 'analyzeVideo'>;
  clipQueue: Pick<ClipQueueService, 'trackAnalysis' | 'pull'>;
  ffmpegService: Pick<FfmpegService, 'probeMedia' | 'extractAudioSegment' | 'extractKeyframeAt'>;
  tempDir: string;
}
type Confirm = (title: string, detail: string, action: string) => Promise<boolean>;
const partSeconds = 1800;
const names = {
  transcript: '语音转写',
  frames: '提取关键帧',
  flash: 'Flash 总结',
  pro: 'Pro 总结',
};

async function fileInfo(path: string, startSec: number) {
  const size = (await stat(path)).size;
  if (!size || size > MAX_CLOUD_BLOB_BYTES)
    throwAppError('INVALID_INPUT', '生成的文件为空或超过 25 MiB，未提交。');
  return {
    hash: createHash('sha256')
      .update(await readFile(path))
      .digest('hex'),
    byteSize: size,
    startSec,
  };
}

export class VideoAnalysis {
  private readonly active = new Set<string>();
  constructor(private readonly deps: AnalysisDeps) {}

  async run(action: AnalyzeVideo, confirm: Confirm) {
    const { localStore, tempDir } = this.deps;
    const account = {
      session: localStore.requireAuthSession(),
      signal: localStore.workspaceSignal,
    };
    const { docId, mediaId } = action;
    const doc = localStore.getDocument(docId);
    const media = doc?.mediaManifest.find((item) => item.id === mediaId);
    if (
      !doc ||
      doc.deletedAt ||
      doc.syncStatus !== 'synced' ||
      !media ||
      media.role === 'decorative' ||
      !['video', 'embed', 'audio'].includes(media.kind)
    )
      throwAppError('NOT_FOUND', '请先同步包含该媒体的笔记。');
    const key = JSON.stringify([account.session.user.id, docId, mediaId]);
    if (this.active.has(key)) throwAppError('CONFLICT', '此媒体正在准备分析，请稍候。');
    this.active.add(key);
    let dir: string | undefined;
    try {
      await mkdir(tempDir, { recursive: true });
      dir = await mkdtemp(join(tempDir, 'analysis-'));
      account.signal.throwIfAborted();
      return await this.prepare(account, doc, media, action, dir, confirm);
    } finally {
      this.active.delete(key);
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }

  private async prepare(
    account: ClipJobAccount,
    doc: LocalDocument,
    media: MediaAsset,
    action: AnalyzeVideo,
    dir: string,
    confirm: Confirm,
  ) {
    const { ffmpegService, casStore, cloudBlobResolver, client, localStore, clipQueue } = this.deps;
    const { signal } = account;
    const { mode, docId, mediaId } = action;
    const sourceHash = media.blobHash ?? null;
    const materials = videoNoteMaterials(doc);
    const note = materials?.media.id === media.id ? materials : undefined;
    const summary = mode === 'flash' || mode === 'pro' ? note : undefined;
    const text = summary?.text ?? '';
    let path = sourceHash ? await casStore.getExistingBlobFilePath(sourceHash) : null;
    signal.throwIfAborted();
    const cloud = localStore.getCloudDocument(doc.id)?.mediaManifest.find((m) => m.id === mediaId);
    const playback =
      path && sourceHash && cloud && !cloud.blobHash && cloud.sourceUrl === media.sourceUrl
        ? { docId, id: mediaId, hash: sourceHash, sourceUrl: media.sourceUrl, kind: media.kind }
        : undefined;
    const needsSource = !media.durationSec || (!text && !summary?.frames.length);
    if (!path && needsSource && sourceHash && cloud?.blobHash === sourceHash) {
      const resolved = await cloudBlobResolver.ensureLocal(sourceHash as BlobHash, {
        forceRetry: true,
      });
      if (!resolved.ok) throwAppError('STORAGE_IO_ERROR', '读取云端原片失败，' + resolved.message);
      path = await casStore.getExistingBlobFilePath(sourceHash);
    }
    signal.throwIfAborted();
    const saved = path ? [] : (summary?.frames ?? []);
    if (!path && !text && !saved.length)
      throwAppError('NOT_FOUND', '请先离线保存原片或关联本地文件，再进行分析。');
    const probe = path ? await ffmpegService.probeMedia(path, signal) : null;
    if (probe && !probe.ok) throw toAppException(probe.error);
    const durationSec = probe?.value.durationSec ?? media.durationSec;
    if (!durationSec) throwAppError('INVALID_INPUT', '无法确定媒体时长，请先检查原片。');
    if (mode === 'transcript' && !probe?.value.hasAudio)
      throwAppError('INVALID_INPUT', '没有音轨，可以直接用 Flash 或 Pro 总结画面。');
    if (mode === 'frames' && !probe?.value.hasVideo)
      throwAppError('INVALID_INPUT', '未找到视频画面。');
    const longConfirmed = Math.max(media.durationSec ?? 0, durationSec) > 7200;
    if (
      longConfirmed &&
      !(await confirm(
        '视频超过 120 分钟',
        '时长约 ' +
          String(Math.ceil(durationSec / 60)) +
          ' 分钟。准备素材可能需要较多时间和临时存储空间，提交前将再次确认积分。',
        '继续准备',
      ))
    )
      return null;
    signal.throwIfAborted();
    const audio: FilePart[] = [],
      frames: FilePart[] = [];
    const files = new Map<string, string>();
    for (const frame of saved) {
      signal.throwIfAborted();
      const local = await cloudBlobResolver.ensureLocal(frame.hash as BlobHash);
      signal.throwIfAborted();
      if (!local.ok) throwAppError('STORAGE_IO_ERROR', '读取笔记画面失败，' + local.message);
      const framePath = await casStore.getExistingBlobFilePath(frame.hash);
      if (!framePath) throwAppError('NOT_FOUND', '未找到笔记中的画面。');
      const part = await fileInfo(framePath, frame.startSec);
      if (part.hash !== frame.hash)
        throwAppError('STORAGE_IO_ERROR', '笔记画面校验失败，请重新同步。');
      frames.push(part);
    }
    if (path && mode === 'transcript') {
      if (durationSec > partSeconds * 96)
        throwAppError('INVALID_INPUT', '单次转写最长支持 48 小时。');
      for (let start = 0; start < durationSec; start += partSeconds) {
        signal.throwIfAborted();
        const result = await ffmpegService.extractAudioSegment(
          path,
          start,
          Math.min(partSeconds, durationSec - start),
          join(dir, String(start) + '.mp3'),
          signal,
        );
        if (!result.ok) throw toAppException(result.error);
        const file = await fileInfo(result.value, start);
        audio.push(file);
        files.set(file.hash, result.value);
      }
    } else if (path && probe?.value.hasVideo && media.kind !== 'audio') {
      for (const sec of previewTimestamps(durationSec)) {
        signal.throwIfAborted();
        const result = await ffmpegService.extractKeyframeAt(
          path,
          sec,
          join(dir, String(sec) + '.jpg'),
          signal,
        );
        if (!result.ok) throw toAppException(result.error);
        const file = await fileInfo(result.value, sec);
        frames.push(file);
        files.set(file.hash, result.value);
      }
    }
    if (!audio.length && !frames.length && !text)
      throwAppError('INVALID_INPUT', '没有可总结的字幕或画面，请先做语音转写。');
    const parsed = VideoAnalysisInputSchema.safeParse({
      docId,
      baseVersion: doc.baseVersion,
      mediaId,
      sourceHash,
      mode,
      durationSec,
      longConfirmed,
      audio,
      frames,
      text,
    });
    if (!parsed.success)
      throwAppError('INVALID_INPUT', '分析材料超过限制，请缩短视频或字幕后重试。');
    const input = parsed.data;
    const quote = await client.estimateVideo(account, input);
    if (quote.completedDocId) {
      await clipQueue.pull(account, quote.completedDocId, playback);
      signal.throwIfAborted();
      return { docId: quote.completedDocId, message: '已使用相同素材的结果，未重复扣分。' };
    }
    const detail =
      quote.credits === 0 && mode !== 'frames'
        ? '将复用已完成的步骤，不再调用模型，本次消耗 0 积分。原结果已移除时会另存一篇视频笔记，保留当前正文。'
        : [
            audio.length
              ? '提交 ' +
                String(audio.length) +
                ' 段压缩音频给语音识别服务。' +
                (note?.text ? '已有字幕，仍要重新转写吗？' : '')
              : mode === 'frames'
                ? '将 ' +
                  String(frames.length) +
                  ' 张原帧保存至云端笔记，不调用模型。原结果已移除时会另存。'
                : '提交' +
                  (text ? '当前笔记的时间轴字幕' : '画面，不含声音和对白') +
                  (frames.length ? '（' + String(frames.length) + ' 张截图）' : '') +
                  '给图文模型。',
            doc.kind === 'video_note'
              ? '结果追加到笔记。如有新编辑，会另存为新笔记。'
              : '仅分析所选媒体，结果另存为视频笔记。',
            '最多 ' +
              String(quote.credits) +
              ' 积分。' +
              (quote.steps > 1
                ? '分 ' + String(quote.steps) + ' 步结算，已完成的步骤不会重复扣分。'
                : ''),
          ].join('\n');
    signal.throwIfAborted();
    if (!(await confirm(names[mode] + ' · ' + (media.title || doc.title), detail, '确认提交')))
      return null;
    const check = () => {
      signal.throwIfAborted();
      const latest = localStore.getDocument(docId);
      if (
        !latest ||
        latest.deletedAt ||
        latest.baseVersion !== doc.baseVersion ||
        !latest.mediaManifest.some(
          (m) =>
            m.id === mediaId &&
            (m.blobHash ?? null) === sourceHash &&
            m.sourceUrl === media.sourceUrl,
        )
      )
        throwAppError('CONFLICT', '笔记或原片已变更，请重新确认。');
    };
    check();
    if (files.size) await this.upload(account, files, audio.length ? 'audio/mpeg' : 'image/jpeg');
    check();
    const job = await client.analyzeVideo(account, input, quote.credits);
    signal.throwIfAborted();
    await clipQueue.trackAnalysis(job, playback);
    signal.throwIfAborted();
    if (job.status === 'failed') throwAppError(job.errorCode, job.errorMessage ?? '分析失败');
    return {
      message:
        job.status === 'completed'
          ? '视频笔记已生成'
          : '已提交' + names[mode] + '，可在任务列表查看进度或中止。',
      docId: job.docId,
    };
  }

  private async upload(
    { session, signal }: ClipJobAccount,
    files: Map<string, string>,
    mime: string,
  ) {
    const { cloudClient } = this.deps;
    const checked = await cloudClient.checkBlobs(session, [...files.keys()]);
    if (!checked.ok) throw toAppException(checked.error);
    for (const hash of new Set(checked.value.missing)) {
      signal.throwIfAborted();
      const path = files.get(hash);
      if (!path) throwAppError('INVALID_INPUT', '服务器请求了本次分析之外的文件。');
      const data = await readFile(path);
      signal.throwIfAborted();
      const uploaded = await cloudClient.uploadBlob(session, hash, data, mime);
      if (!uploaded.ok) throw toAppException(uploaded.error);
    }
  }
}
