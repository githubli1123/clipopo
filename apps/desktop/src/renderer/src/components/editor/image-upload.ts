import type { Editor } from '@tiptap/react';
import {
  ALLOWED_INGEST_IMAGE_MIMES,
  MAX_INGEST_IMAGE_BYTES,
  type BlobsIngestImageInput,
} from '../../../../shared/ipc.js';

type AllowedMime = (typeof ALLOWED_INGEST_IMAGE_MIMES)[number];

const ALLOWED_MIME_SET = new Set<string>(ALLOWED_INGEST_IMAGE_MIMES);

export function isAllowedImageFile(file: File): boolean {
  return ALLOWED_MIME_SET.has(file.type.toLowerCase());
}

function defaultAltFromFileName(fileName: string): string {
  const cleaned = fileName.replace(/\.[^.]+$/, '').trim();
  return cleaned || '图片';
}

export async function uploadImageFileToCas(
  file: File,
): Promise<{ readonly hash: string; readonly alt: string }> {
  const mime = file.type.toLowerCase();
  if (!ALLOWED_MIME_SET.has(mime)) {
    throw new Error(`不支持的图片格式：${file.type || '未知'}`);
  }
  if (file.size <= 0 || file.size > MAX_INGEST_IMAGE_BYTES) {
    throw new Error('图片大小必须在 1 字节到 25MB 之间');
  }
  const bridge = window.clipopoBridge;
  if (!bridge?.ingestImage) {
    throw new Error('本地图片存储桥接不可用');
  }

  const buffer = await file.arrayBuffer();
  const payload: BlobsIngestImageInput = {
    mimeType: mime as AllowedMime,
    bytes: new Uint8Array(buffer),
    fileName: file.name || undefined,
  };
  const res = await bridge.ingestImage(payload);
  if (!res.ok) {
    throw new Error(res.error.message || '图片写入本地存储失败');
  }
  return {
    hash: res.value.hash,
    alt: defaultAltFromFileName(file.name),
  };
}

export async function insertUploadedImages(
  editor: Editor,
  files: readonly File[],
  onError?: (message: string) => void,
  insertPos?: number,
): Promise<void> {
  const imageFiles = files.filter((file) => file.type.startsWith('image/'));
  if (imageFiles.length === 0) {
    return;
  }

  let currentPos = insertPos;
  for (const file of imageFiles) {
    if (editor.isDestroyed) {
      return;
    }
    try {
      const uploaded = await uploadImageFileToCas(file);
      if (editor.isDestroyed) {
        return;
      }
      const node = {
        type: 'mediaBlock',
        attrs: {
          src: `blob://${uploaded.hash}`,
          alt: uploaded.alt,
        },
      };
      if (currentPos !== undefined) {
        editor.chain().focus().insertContentAt(currentPos, node).run();
        currentPos += 1;
      } else {
        editor.chain().focus().insertContent(node).run();
      }
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : '图片插入失败';
      onError?.(msg);
    }
  }
}
