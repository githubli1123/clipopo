import { randomUUID } from 'node:crypto';
import { buildOfflineVideoNoteMarkdown } from '@clipopo/core';
import {
  classifyClipUrl,
  formatBlobUri,
  formatVideoTimestamp,
  formatVideoTimestampLink,
  throwAppError,
  videoNoteMaterials,
  type VideoCapture,
  type ClipJobCheckpoint,
  type MediaAsset,
} from '@clipopo/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { ServerDb } from '../db/client.js';
import { blobs, clipJobs, documents } from '../db/schema.js';
import { xiaohongshuMainVideo } from '../jobs/xiaohongshu-video.js';
import { canonicalizeClipUrl } from '../jobs/url-canonicalizer.js';
import {
  allocateUserSyncSeq,
  isEmptyRestrictedStub,
  lockUserRow,
  toBodySnapshot,
  type DbTransaction,
  type DocumentRow,
} from './pg-document-helpers.js';
import {
  type ClipJobRow,
  toClipJobDto,
  loadJobCheckpoints,
  saveVideoRequest,
} from './pg-clip-job-helpers.js';

export function confirmDuration(db: ServerDb, userId: string, jobId: string, now: Date) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(clipJobs)
      .where(and(eq(clipJobs.id, jobId), eq(clipJobs.userId, userId)))
      .for('update');
    if (!row) throwAppError('NOT_FOUND', '未找到此任务。');
    if (row.pool !== 'video' || row.status !== 'waiting_human' || row.gateReason !== 'long_video')
      throwAppError('CONFLICT', '当前任务没有等待确认时长。');
    const request = (await loadJobCheckpoints(tx, jobId)).find(
      (cp) => cp.stepName === 'video_request',
    );
    await saveVideoRequest(tx, jobId, request?.overwriteVersion ?? null, now, true);
    const [queued] = await tx
      .update(clipJobs)
      .set({ status: 'queued', gateReason: null, updatedAt: now })
      .where(eq(clipJobs.id, jobId))
      .returning();
    return toClipJobDto(queued!);
  });
}

async function checkFiles(tx: DbTransaction, userId: string, cp: VideoCapture, audio: boolean) {
  const { blobHash, posterBlobHash, frames } = cp;
  const images = [...frames.map((f) => f.hash), ...(posterBlobHash ? [posterBlobHash] : [])];
  const hashes = [...new Set([...images, ...(blobHash ? [blobHash] : [])])];
  if (!hashes.length) return { hashes };
  const rows = await tx
    .select()
    .from(blobs)
    .where(and(eq(blobs.userId, userId), inArray(blobs.hash, hashes)))
    .for('share');
  const typeOf = (h: string) => rows.find((file) => file.hash === h)?.mimeType;
  const mimeType = blobHash ? typeOf(blobHash) : undefined;
  if (
    (blobHash && !mimeType?.startsWith(audio ? 'audio/' : 'video/')) ||
    images.some((h) => !typeOf(h)?.startsWith('image/'))
  )
    throwAppError('INVALID_INPUT', '视频或图片未上传到本账号，或文件类型不匹配。');
  return { hashes, mimeType };
}
export async function verifyVideoCheckpoint(
  tx: DbTransaction,
  job: ClipJobRow,
  cp: VideoCapture | Extract<ClipJobCheckpoint, { stepName: 'video_duration' }>,
  now: Date,
) {
  const route = classifyClipUrl(job.url);
  const post = xiaohongshuMainVideo(job.url, job.cleanedResult);
  const platform = post ? 'xiaohongshu' : route.kind === 'video' ? route.platform : undefined;
  if (job.pool !== 'video' || !platform || job.id !== cp.jobId)
    throwAppError('INVALID_INPUT', '视频检查点与任务不匹配。');
  const request = (await loadJobCheckpoints(tx, job.id)).find(
    (c) => c.stepName === 'video_request',
  );
  if (cp.stepName === 'video_duration') {
    if (request?.longConfirmed) throwAppError('INVALID_INPUT', '用户已确认继续采集。');
    await tx
      .update(clipJobs)
      .set({
        status: 'waiting_human',
        gateReason: 'long_video',
        // The user chose this desktop for verification. A cloud-only job cannot claim its pin.
        ...(job.humanTakeover ? { targetRunner: 'desktop' } : {}),
        leaseId: null,
        leaseOwnerId: null,
        leaseExpiresAt: null,
        humanTakeover: false,
        updatedAt: now,
      })
      .where(eq(clipJobs.id, job.id));
    return;
  }
  if (cp.url !== job.url) throwAppError('INVALID_INPUT', '视频来源与任务不匹配。');
  const duration = cp.durationSec ?? post?.durationSec;
  if (
    !request?.longConfirmed &&
    ((duration ?? 0) > 7200 ||
      (post?.durationSec ?? 0) > 7200 ||
      cp.segments.some((seg) => seg.endSec > 7200) ||
      cp.frames.some((f) => f.startSec > 7200))
  )
    throwAppError('INVALID_INPUT', '长视频尚未确认。');
  if (
    cp.segments.some((seg) => seg.endSec < seg.startSec) ||
    cp.frames.some(
      (f, i) =>
        (duration !== undefined && f.startSec >= duration) ||
        (i > 0 && Math.floor(f.startSec) <= Math.floor(cp.frames[i - 1]!.startSec)),
    )
  )
    throwAppError('INVALID_INPUT', '时间轴无效。');
  if (!cp.segments.length && !cp.frames.length && !cp.blobHash)
    throwAppError('INVALID_INPUT', '没有可用字幕、画面或原片，请在电脑上重新采集。');
  const audio = platform === 'xiaoyuzhou';
  const files = await checkFiles(tx, job.userId, cp, audio);
  return { audio, ...files, platform, post, duration, version: request?.overwriteVersion };
}

function plain(value: string) {
  return value
    .replace(/\s+/g, ' ')
    .replace(/(?:clipopo-)?blob:\/\/|media:\/\//gi, '')
    .replace(/[\\[\]*_`<>]/g, (c) => '\\' + c);
}
function renderDescription(markdown: string, title: string) {
  const text = markdown
    .replace(/^!\[[^\n]*\]\(media:\/\/m\d+\)$/gm, '')
    .replace(/\[(#[^\]\n]+)\]\(https?:\/\/[^\s)]+\)/g, '$1')
    .trim();
  const body = text.startsWith(title + '\n') ? text.slice(title.length).trim() : text;
  if (!body || body === title) return '';
  return (
    '\n\n## 原帖说明\n\n' +
    body
      .split('\n')
      .map((line) => '> ' + plain(line))
      .join('\n')
  );
}
function renderCapture(cp: VideoCapture) {
  const content = buildOfflineVideoNoteMarkdown({
    title: plain(cp.title),
    mediaId: 'v1',
    durationSec: cp.durationSec,
    sourceUrl: cp.url.replaceAll('(', '%28').replaceAll(')', '%29'),
    transcriptSource: cp.segments.length ? 'platform_subtitle' : 'none',
    segments: cp.segments.map((seg) => ({ ...seg, text: plain(seg.text) })),
  });
  if (!cp.frames.length) return content;
  const preview = cp.frames
    .map(
      (f) =>
        '![画面预览 ' +
        formatVideoTimestamp(f.startSec) +
        '](' +
        formatBlobUri(f.hash) +
        ')\n\n' +
        formatVideoTimestampLink(f.startSec),
    )
    .join('\n\n');
  return content.replace('## 字幕与时间轴', '## 画面预览\n\n' + preview + '\n\n## 字幕与时间轴');
}

function frameCount(frames: VideoCapture['frames']) {
  return new Set(frames.map((frame) => frame.hash)).size;
}

function overwriteConflict(
  previous: DocumentRow,
  capture: VideoCapture,
  asset: MediaAsset,
  contentMd: string,
  hashes: string[],
) {
  const prior = videoNoteMaterials(previous);
  if (
    !prior ||
    prior.media.kind !== asset.kind ||
    !URL.canParse(prior.media.sourceUrl) ||
    canonicalizeClipUrl(prior.media.sourceUrl) !== canonicalizeClipUrl(capture.url)
  )
    return '无法确认与原笔记为同一媒体';
  if (/^## 原帖说明$/m.test(previous.contentMd) && !/^## 原帖说明$/m.test(contentMd))
    return '本次未获取原帖说明';
  if (prior.media.blobHash && !asset.blobHash) return '本次未获取已保存的原片';
  if (prior.media.blobHash && prior.media.blobHash !== asset.blobHash)
    return '同一链接的原片已变化';
  if (prior.media.posterBlobHash && !asset.posterBlobHash) return '本次未获取封面';
  if (prior.media.durationSec && !asset.durationSec) return '本次未获取媒体时长';
  if (
    /^## (?:语音转写与时间轴|(?:Flash|Pro) 视频总结|关键帧与时间点)\s*$/m.test(previous.contentMd)
  )
    return '覆盖会移除已有的分析结果';
  if (frameCount(prior.frames) > frameCount(capture.frames)) return '本次获取的画面更少';
  if (!capture.segments.length && /^> 转写来源：(?:平台字幕|语音转写)$/m.test(previous.contentMd))
    return '本次未获取已有字幕';
  if (prior.text) {
    // Compare the actual rendered timeline: the formatter groups subtitles by minute.
    const next = videoNoteMaterials({
      kind: 'video_note',
      mediaManifest: [asset],
      contentMd,
      assetHashes: hashes,
    });
    if (!next?.text || next.text.split('\n').length < prior.text.split('\n').length)
      return '本次获取的字幕时间点更少';
  }
  return !capture.frames.length && !capture.segments.length ? '没有可更新的时间轴' : undefined;
}

export async function commitVideoCapture(tx: DbTransaction, job: ClipJobRow, now: Date) {
  const cp = (await loadJobCheckpoints(tx, job.id)).find((c) => c.stepName === 'video_capture');
  if (!cp) throwAppError('INVALID_INPUT', '缺少视频采集检查点。');
  await lockUserRow(tx, job.userId);
  const verified = await verifyVideoCheckpoint(tx, job, cp, now);
  if (!verified) throwAppError('INVALID_INPUT', '没有确认视频时长。');
  const { audio, platform, mimeType, hashes, version, post, duration } = verified;
  const original = post ? job.cleanedResult : null;
  const title = original?.doc.title.trim() || cp.title;
  const asset: MediaAsset = {
    id: 'v1',
    kind: audio ? 'audio' : 'video',
    provider: platform,
    sourceUrl: job.url,
    title,
    durationSec: duration,
    posterUrl: post?.posterUrl,
    role: 'content',
    mimeType,
    blobHash: cp.blobHash,
    posterBlobHash: cp.posterBlobHash,
    status: cp.blobHash ? 'local' : 'remote_only',
    archiveState: cp.blobHash ? 'archived' : 'metadata_only',
  };
  const contentMd =
    renderCapture({ ...cp, title, durationSec: duration }) +
    (original ? renderDescription(original.markdown, title) : '');
  if (contentMd.length > 5000000) throwAppError('INVALID_INPUT', '视频字幕超过单篇笔记长度限制。');
  const target = job.overwriteDocId ?? job.docId;
  const docId = target ?? randomUUID();
  const existing = target
    ? await tx.query.documents.findFirst({
        where: and(eq(documents.userId, job.userId), eq(documents.id, target)),
      })
    : undefined;
  let conflict: string | undefined;
  if (target) {
    if (!existing || existing.deletedAt) conflict = '原笔记已删除';
    else if (job.overwriteDocId) {
      conflict =
        existing.kind !== 'video_note' || existing.version !== version
          ? '原笔记已变更'
          : overwriteConflict(existing, cp, asset, contentMd, hashes);
    } else if (!isEmptyRestrictedStub(existing, job.canonicalUrl)) {
      conflict = '原笔记已变更';
    }
  }
  if (conflict) {
    const [failed] = await tx
      .update(clipJobs)
      .set({
        status: 'failed',
        failedStage: 'committing',
        errorCode: 'CONFLICT',
        errorMessage: conflict + '，未覆盖原笔记。可另存为新笔记。',
        leaseId: null,
        leaseOwnerId: null,
        leaseExpiresAt: null,
        humanTakeover: false,
        updatedAt: now,
      })
      .where(eq(clipJobs.id, job.id))
      .returning();
    return toClipJobDto(failed!);
  }
  const values = {
    kind: 'video_note',
    title,
    author: original?.doc.author,
    publishedAt: original?.doc.published,
    sourceUrl: job.url,
    contentMd,
    mediaManifest: [asset],
    assetHashes: hashes,
    wordCount: contentMd.replace(/\s+/g, '').length,
    clipRule: 'video:' + platform,
    updatedAt: now,
    syncSeq: await allocateUserSyncSeq(tx, job.userId),
  };
  if (existing) {
    await tx
      .update(documents)
      .set({
        ...values,
        version: existing.version + 1,
        lastMutationId: null,
        previousSnapshot: job.overwriteDocId ? toBodySnapshot(existing, now) : null,
      })
      .where(and(eq(documents.id, docId), eq(documents.userId, job.userId)));
  } else {
    await tx.insert(documents).values({
      ...values,
      id: docId,
      userId: job.userId,
      createdAt: now,
      folderPath: job.folderPath,
    });
  }
  const degradedReasons: string[] = [];
  if (!cp.segments.length) degradedReasons.push('未获取平台字幕');
  if (!cp.blobHash) degradedReasons.push('原片未上云');
  if (post?.posterUrl && !cp.posterBlobHash) degradedReasons.push('视频封面未上云');
  if (!audio) {
    const count = frameCount(cp.frames);
    if (!count) degradedReasons.push('未获取视频画面');
    else if (count === 1) degradedReasons.push('仅获取 1 张视频画面');
  }
  const [done] = await tx
    .update(clipJobs)
    .set({
      status: 'completed',
      docId,
      leaseId: null,
      leaseOwnerId: null,
      leaseExpiresAt: null,
      humanTakeover: false,
      degradedReasons,
      updatedAt: now,
    })
    .where(eq(clipJobs.id, job.id))
    .returning();
  return toClipJobDto(done!);
}
