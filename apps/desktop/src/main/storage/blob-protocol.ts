import { BlobHashHexSchema } from '@clipopo/shared';
import { protocol } from 'electron';
import type { CasBlobStore } from './cas-blob-store.js';

export const CLIPOPO_BLOB_SCHEME = 'clipopo-blob';

export function registerBlobSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: CLIPOPO_BLOB_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
      },
    },
  ]);
}

function extractHashFromBlobUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== `${CLIPOPO_BLOB_SCHEME}:`) {
      return null;
    }
    const candidate = parsed.hostname || parsed.pathname.replace(/^\/+/, '');
    const validated = BlobHashHexSchema.safeParse(candidate);
    return validated.success ? validated.data.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function registerBlobProtocolHandler(casStore: CasBlobStore): void {
  protocol.handle(CLIPOPO_BLOB_SCHEME, async (request) => {
    const hash = extractHashFromBlobUrl(request.url);
    if (!hash) {
      return new Response('Invalid blob hash', { status: 400 });
    }
    const blob = await casStore.readBytes(hash);
    if (!blob) {
      return new Response('Blob not found', { status: 404 });
    }
    return new Response(Buffer.from(blob.data), {
      status: 200,
      headers: {
        'content-type': blob.mimeType,
        'content-length': String(blob.data.byteLength),
        'cache-control': 'private, max-age=31536000, immutable',
      },
    });
  });
}
