import type { ClipJobDto } from '@clipopo/shared';
import type { ClipJobAccount, ClipJobsClient } from '../sync/clip-jobs-client.js';

// Pages are ordered by creation, not last update. A running job may fall off the first
// page during a busy import, so keep following those job IDs until they finish.
export async function readJobFeed(
  client: Pick<ClipJobsClient, 'list' | 'get'>,
  account: ClipJobAccount,
  head: string | undefined,
  following: readonly string[],
) {
  const byId = new Map<string, ClipJobDto>();
  let cursor: string | undefined;
  let newest: string | undefined;
  do {
    const page = await client.list(account, cursor);
    newest ??= page.jobs[0]?.id;
    for (const job of page.jobs) byId.set(job.id, job);
    cursor = page.nextCursor ?? undefined;
    if (head && page.jobs.some((job) => job.id === head)) break;
  } while (cursor);

  for (const id of following) {
    if (!byId.has(id)) byId.set(id, await client.get(account, id));
  }
  // A video may start its first billable step after it leaves the newest page.
  const pendingVideos: string[] = [];
  for (const [id, job] of byId) {
    if (job.pool !== 'video' || job.credits) continue;
    if (!['completed', 'canceled', 'failed'].includes(job.status)) pendingVideos.push(id);
    byId.delete(id);
  }
  return { head: newest, jobs: byId, pendingVideos };
}
