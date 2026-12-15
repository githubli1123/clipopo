import { z } from 'zod';

export const BlobHashHexSchema = z.string().regex(/^[0-9a-f]{64}$/i, 'Invalid sha256 hex hash');

export type BlobHashHex = z.infer<typeof BlobHashHexSchema>;
