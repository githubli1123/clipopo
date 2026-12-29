import { z } from 'zod';

const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i;

const FolderSegmentSchema = z
  .string()
  .refine((segment) => !/[\p{Cc}\\:*?"<>|]/u.test(segment), 'Invalid folder character')
  .transform((segment) => segment.normalize('NFC').trim().replace(/ +/g, ' '))
  .pipe(
    z
      .string()
      .min(1)
      .refine((segment) => !segment.endsWith('.'), 'Folder names cannot end in a dot')
      .refine((segment) => !WINDOWS_DEVICE_NAME.test(segment), 'Reserved folder name'),
  );

export const FolderPathSchema = z
  .string()
  .transform((path) => path.split('/'))
  .pipe(z.array(FolderSegmentSchema).max(3))
  .transform((segments) => segments.join('/'));

export type FolderPath = z.infer<typeof FolderPathSchema>;
