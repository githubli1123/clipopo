import { SubmitClipJobSchema } from '@clipopo/shared';
import { z } from 'zod';
import type { MobileClient, Session } from './api';

const entry = z.object({
  id: z.uuid(),
  url: SubmitClipJobSchema.shape.url,
  userId: z.string().min(1),
  origin: z.string().min(1),
  createdAt: z.number().positive(),
});
const share = z.discriminatedUnion('state', [
  entry.extend({ state: z.literal('queued') }),
  entry.extend({ state: z.literal('failed'), detail: z.string() }),
  entry.extend({ state: z.literal('duplicate'), docId: z.string().min(1) }),
]);

export type Share = z.infer<typeof share>;

export function pendingShares(raw: string, session: Session): Share[] {
  const items = z.array(share).parse(JSON.parse(raw));
  if (items.some((item) => item.userId !== session.user.id || item.origin !== session.origin)) {
    throw new Error('分享记录与当前账号或服务器不符');
  }
  return items.sort((a, b) => b.createdAt - a.createdAt);
}

export async function submitShare(
  item: Share,
  client: Pick<MobileClient, 'submit'>,
  resolve: (id: string, duplicateDocId: string | null) => Promise<void>,
) {
  if (item.state === 'queued') throw new Error('系统正在提交这条分享');
  const result = await client.submit(item.url, item.state === 'duplicate' ? item.docId : undefined);
  await resolve(item.id, result.code === 'ACCEPTED' ? null : result.docId);
}
