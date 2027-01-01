import { createHash } from 'node:crypto';
import type { CloudBlobStoragePort } from '@clipopo/core';
import {
  BlobHashHexSchema,
  MAX_CLOUD_BLOB_BYTES,
  throwAppError,
  type AiService,
  type JobAiRequest,
} from '@clipopo/shared';
import { and, eq } from 'drizzle-orm';
import { blobs, clipJobCheckpoints } from '../db/schema.js';
import type { AiConfig } from '../env.js';
import type { DbTransaction } from '../repositories/pg-document-helpers.js';

export const maxOutputTokens = 2048;
const MiB = 1024 * 1024;
const audioTypes = new Map([
  ['audio/mpeg', 'mp3'],
  ['audio/mp3', 'mp3'],
  ['audio/wav', 'wav'],
  ['audio/x-wav', 'wav'],
  ['audio/mp4', 'm4a'],
  ['audio/x-m4a', 'm4a'],
  ['audio/flac', 'flac'],
  ['audio/ogg', 'ogg'],
]);
type Asset = typeof blobs.$inferSelect;

export function costFor(service: AiService, usage: number, config: AiConfig) {
  return Math.ceil(usage / (service === 'asr' ? MiB : 1000)) * config.rates[service];
}

export function summaryTokens(input: Extract<JobAiRequest, { stepName: 'ai_summary' }>) {
  return (
    Buffer.byteLength(input.instruction) +
    Buffer.byteLength(input.text) +
    128 +
    input.imageHashes.length * 4096 +
    maxOutputTokens
  );
}

async function asset(tx: DbTransaction, userId: string, hash: string) {
  const [meta] = await tx
    .select()
    .from(blobs)
    .where(and(eq(blobs.userId, userId), eq(blobs.hash, hash)));
  if (!meta) throwAppError('NOT_FOUND', '未找到本账号的媒体文件。');
  if (meta.byteSize < 1 || meta.byteSize > MAX_CLOUD_BLOB_BYTES)
    throwAppError('INVALID_INPUT', '文件大小必须在 1 字节到 25 MiB 之间。');
  return meta;
}

// Resolve references under the job lock, before handing the job from a runner to the server.
export async function prepareStep(
  tx: DbTransaction,
  userId: string,
  jobId: string,
  input: JobAiRequest,
  config: AiConfig,
) {
  const model =
    input.stepName === 'transcript'
      ? config.asrModel
      : input.modelTier === 'flash'
        ? config.flashModel
        : config.proModel;
  if (!model || !config.apiKey)
    throwAppError('INTERNAL_ERROR', '服务端尚未配置该模型或凭证，未预留积分。');
  if (input.stepName === 'transcript') {
    const [audio] = await tx
      .select()
      .from(clipJobCheckpoints)
      .where(
        and(
          eq(clipJobCheckpoints.jobId, jobId),
          eq(clipJobCheckpoints.stepKey, 'audio:' + input.mediaId),
        ),
      );
    const cp = audio?.checkpoint;
    if (
      cp?.stepName !== 'audio' ||
      cp.jobId !== jobId ||
      cp.mediaId !== input.mediaId ||
      !BlobHashHexSchema.safeParse(cp.audioBlobKey).success
    )
      throwAppError('INVALID_INPUT', '该媒体没有可用的音频检查点。');
    const file = await asset(tx, userId, cp.audioBlobKey.toLowerCase());
    const extension = audioTypes.get(file.mimeType);
    if (!extension) throwAppError('INVALID_INPUT', '不支持这种音频格式。');
    return {
      kind: 'asr' as const,
      model,
      file,
      extension,
      estimated: costFor('asr', file.byteSize, config),
    };
  }
  const images: Asset[] = [];
  let bytes = 0;
  for (const hash of input.imageHashes) {
    const file = await asset(tx, userId, hash);
    bytes += file.byteSize;
    if (
      !['image/png', 'image/jpeg', 'image/webp'].includes(file.mimeType) ||
      bytes > MAX_CLOUD_BLOB_BYTES
    )
      throwAppError('INVALID_INPUT', '仅支持 JPEG、PNG 和 WebP，图片合计最多 25 MiB。');
    images.push(file);
  }
  // Conservative byte estimate plus framing, vision and completion budgets. Never exceed the hold.
  const estimate = summaryTokens(input);
  return {
    kind: input.modelTier,
    model,
    images,
    instruction: input.instruction,
    text: input.text,
    estimated: costFor(input.modelTier, estimate, config),
  };
}

export type PreparedStep = Awaited<ReturnType<typeof prepareStep>>;

export async function readAsset(storage: CloudBlobStoragePort, file: Asset, signal: AbortSignal) {
  signal.throwIfAborted();
  const result = await storage.get(file.storageKey);
  signal.throwIfAborted();
  if (!result.ok)
    throwAppError(result.error.code, '读取云端媒体失败。', { retryable: result.error.retryable });
  const data = result.value.data;
  if (
    data.byteLength !== file.byteSize ||
    createHash('sha256').update(data).digest('hex') !== file.hash
  )
    throwAppError('STORAGE_IO_ERROR', '云端媒体内容与校验值不一致。');
  return Buffer.from(data);
}
