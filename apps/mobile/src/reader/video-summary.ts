import { videoNoteMaterials, VideoAnalysisInputSchema, type CloudDocument } from '@clipopo/shared';
import type { MobileClient } from '../api';

export type SummaryResult = { docId: string; reused: boolean } | { jobId: string };

export async function summarizeNote(
  doc: CloudDocument,
  client: Pick<MobileClient, 'asset' | 'estimateVideo' | 'analyzeVideo'>,
  mode: 'flash' | 'pro',
  confirm: (prompt: string, action: string) => Promise<boolean>,
  signal: AbortSignal,
): Promise<SummaryResult | undefined> {
  signal.throwIfAborted();
  const source = videoNoteMaterials(doc);
  if (doc.deletedAt || !source || (!source.text && !source.frames.length))
    throw new Error('请先在电脑上转写或提取关键帧。');
  const { media, text } = source;
  const durationSec = media.durationSec;
  if (!durationSec) throw new Error('缺少时长，请在电脑上重新解析视频。');
  const longConfirmed = durationSec > 7200;
  if (
    longConfirmed &&
    !(await confirm('视频超过 120 分钟，是否准备已有的字幕和画面？', '继续准备'))
  )
    return;
  signal.throwIfAborted();
  const frames = await Promise.all(
    source.frames.map(async (frame) => {
      const { byteSize, mimeType } = await client.asset(frame.hash);
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(mimeType))
        throw new Error('笔记画面格式不可用。');
      return { ...frame, byteSize };
    }),
  );
  signal.throwIfAborted();
  const parsed = VideoAnalysisInputSchema.safeParse({
    docId: doc.id,
    baseVersion: doc.version,
    sourceHash: media.blobHash ?? null,
    mediaId: media.id,
    mode,
    durationSec,
    longConfirmed,
    audio: [],
    frames,
    text,
  });
  if (!parsed.success) throw new Error('材料超过限制或时间点无效，请在电脑上核对视频。');
  const input = parsed.data;
  const quote = await client.estimateVideo(input);
  signal.throwIfAborted();
  if (quote.completedDocId) return { docId: quote.completedDocId, reused: true };
  const materials = [
    text ? '时间轴字幕' : '',
    frames.length ? String(frames.length) + ' 张画面' : '',
  ]
    .filter(Boolean)
    .join('和');
  const prompt =
    quote.credits === 0
      ? '复用已完成的总结，不再调用模型，本次消耗 0 积分。原结果已移除时会另存一篇视频笔记。'
      : '将' +
        materials +
        '提交给图文模型，不上传原片。' +
        (text ? '' : '结果不含对白。') +
        '最多扣除 ' +
        String(quote.credits) +
        ' 积分。结果将追加到这篇笔记，期间有新编辑会另存。';
  if (!(await confirm(prompt, '确认提交'))) return;
  signal.throwIfAborted();
  const job = await client.analyzeVideo(input, quote.credits);
  if (job.status === 'failed') throw new Error(job.errorMessage ?? '视频分析失败。');
  if (job.status === 'canceled') throw new Error('视频分析已取消。');
  return job.status === 'completed' ? { docId: job.docId, reused: false } : { jobId: job.id };
}
