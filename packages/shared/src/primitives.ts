import { z } from 'zod';

export const HttpUrlSchema = z.url({
  protocol: /^https?$/,
  message: 'URL must use http or https scheme',
});

export const BlobHashHexSchema = z.string().regex(/^[0-9a-f]{64}$/i, 'Invalid sha256 hex hash');

export type BlobHashHex = z.infer<typeof BlobHashHexSchema>;
