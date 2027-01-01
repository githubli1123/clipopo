import {
  VideoAnalysisInputSchema,
  VideoAnalysisQuoteSchema,
  StartVideoAnalysisSchema,
  type VideoAnalysisInput,
  AuthSessionResponseSchema,
  BlobDownloadUrlResponseSchema,
  ClipJobDtoSchema,
  MobilePushPreferenceSchema,
  MobilePushStateSchema,
  type MobilePushPreference,
  createResultEnvelopeSchema,
  isNewerDocumentWrite,
  ListClipJobsResponseSchema,
  LoginRequestSchema,
  PatchDocumentMetadataRequestSchema,
  RegisterRequestSchema,
  RestoreDocumentsResponseSchema,
  SubmitClipJobResultSchema,
  SubmitClipJobSchema,
  SyncPullResponseSchema,
  SyncPushAckSchema,
  SyncPushDocSchema,
  SyncPushResponseSchema,
  type CloudDocument,
  type PatchDocumentMetadataRequest,
} from '@clipopo/shared';
import { fetch } from 'expo/fetch';
import { z } from 'zod';

export function serverOrigin(input: string): string {
  const url = new URL(input.trim());
  const local = ['localhost', '127.0.0.1', '10.0.2.2', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('请使用 HTTPS 服务器地址，不含路径、密码或查询参数');
  return url.origin;
}

export const SessionSchema = AuthSessionResponseSchema.extend({
  origin: z.string().transform(serverOrigin),
}).refine((s) => s.device.platform === 'mobile' && s.device.userId === s.user.id);
export type Session = z.infer<typeof SessionSchema>;

export class SessionExpired extends Error {}

export async function request<T extends z.ZodType>(
  server: { origin: string; accessToken?: string },
  path: string,
  result: T,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
): Promise<z.output<T>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(server.origin + '/v1/' + path, {
      method,
      headers: {
        ...(server.accessToken ? { Authorization: 'Bearer ' + server.accessToken } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      redirect: 'error',
    });
    if (response.status === 401 && server.accessToken) {
      throw new SessionExpired('登录已过期，请重新登录');
    }
    const data: unknown = await response.json();
    const parsed = createResultEnvelopeSchema(z.unknown()).safeParse(data);
    if (!parsed.success)
      throw new Error('无法识别服务器返回的数据（HTTP ' + response.status + '）');
    if (!parsed.data.ok) throw new Error(parsed.data.error.message);
    if (!response.ok) throw new Error('请求失败（HTTP ' + response.status + '）');
    const value = result.safeParse(parsed.data.value);
    if (!value.success) throw new Error('服务器返回的数据格式不正确');
    return value.data;
  } finally {
    clearTimeout(timeout);
  }
}

export async function signIn(
  server: string,
  email: string,
  password: string,
  deviceName: string,
  inviteCode?: string,
): Promise<Session> {
  const origin = serverOrigin(server);
  const registering = inviteCode !== undefined;
  const schema = registering ? RegisterRequestSchema : LoginRequestSchema;
  const input = schema.safeParse({
    email: email.trim(),
    password,
    platform: 'mobile',
    deviceName,
    inviteCode: inviteCode?.trim() || undefined,
  });
  if (!input.success) {
    const field = input.error.issues[0]?.path[0];
    if (field === 'email') throw new Error('请检查邮箱地址');
    if (field === 'inviteCode') throw new Error('请检查邀请码，最多 128 个字符');
    if (field === 'password')
      throw new Error(registering ? '注册密码需要 8 至 128 位' : '请输入密码，最多 128 位');
    throw new Error('请检查设备名称');
  }
  const path = registering ? 'auth/register' : 'auth/login';
  const session = await request({ origin }, path, AuthSessionResponseSchema, input.data);
  return SessionSchema.parse({ ...session, origin });
}

export type Library = { cursor: number; docs: Map<string, CloudDocument> };
export const emptyLibrary = (): Library => ({ cursor: 0, docs: new Map() });

export function mobileClient(session: Session) {
  const assertOwner = (value: { userId: string }) => {
    if (value.userId !== session.user.id) throw new Error('服务器返回了其他账号的数据');
  };
  return {
    async pull(current: Library): Promise<Library> {
      let { cursor } = current;
      const docs = new Map(current.docs);
      for (;;) {
        const page = await request(
          session,
          'sync/pull?limit=50&cursor=' + cursor,
          SyncPullResponseSchema,
        );
        for (const doc of page.docs) {
          assertOwner(doc);
          const prior = docs.get(doc.id);
          if (!prior || isNewerDocumentWrite(doc, prior)) docs.set(doc.id, doc);
        }
        if (page.nextCursor < cursor || (page.hasMore && page.nextCursor === cursor))
          throw new Error('同步进度异常，请刷新');
        if (!page.hasMore) return { docs, cursor: page.nextCursor };
        cursor = page.nextCursor;
      }
    },
    async pushState() {
      return (await request(session, 'devices/mobile-push', MobilePushStateSchema)).enabled;
    },
    async setPush(input: MobilePushPreference) {
      const result = await request(
        session,
        'devices/mobile-push',
        MobilePushStateSchema,
        MobilePushPreferenceSchema.parse(input),
        'PUT',
      );
      if (result.enabled !== input.enabled) throw new Error('服务器未确认通知设置');
    },
    async job(id: string) {
      const { job } = await request(
        session,
        'clip-jobs/' + encodeURIComponent(id),
        z.object({ job: ClipJobDtoSchema }),
      );
      assertOwner(job);
      if (job.id !== id) throw new Error('服务器返回的任务与通知不符');
      return job;
    },
    estimateVideo(input: VideoAnalysisInput) {
      return request(
        session,
        'clip-jobs/video-analysis/estimate',
        VideoAnalysisQuoteSchema,
        VideoAnalysisInputSchema.parse(input),
      );
    },
    async analyzeVideo(input: VideoAnalysisInput, maxCredits: number) {
      const { job } = await request(
        session,
        'clip-jobs/video-analysis',
        z.object({ job: ClipJobDtoSchema }),
        StartVideoAnalysisSchema.parse({ input, maxCredits }),
      );
      assertOwner(job);
      if (!job.analysis || job.pool !== 'video') throw new Error('服务器未确认视频分析任务');
      return job;
    },
    async confirmDuration(id: string) {
      const { job } = await request(
        session,
        'clip-jobs/' + encodeURIComponent(id) + '/confirm-duration',
        z.object({ job: ClipJobDtoSchema }),
        {},
      );
      assertOwner(job);
      if (job.id !== id || job.status !== 'queued') throw new Error('未确认继续采集，请刷新任务。');
    },
    async cancelJob(id: string) {
      const { job } = await request(
        session,
        'clip-jobs/' + encodeURIComponent(id) + '/cancel',
        z.object({ job: ClipJobDtoSchema }),
        {},
      );
      assertOwner(job);
      if (job.id !== id || job.status !== 'canceled')
        throw new Error('中止未获确认，请刷新任务状态');
      return job;
    },
    async jobs(cursor?: string) {
      const path = 'clip-jobs?limit=50' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      const page = await request(session, path, ListClipJobsResponseSchema);
      for (const job of page.jobs) assertOwner(job);
      if (cursor && page.nextCursor === cursor) throw new Error('任务列表返回重复分页');
      return page;
    },
    async submit(url: string, overwriteDocId?: string) {
      const result = await request(
        session,
        'clip-jobs',
        SubmitClipJobResultSchema,
        SubmitClipJobSchema.parse({ url, overwriteDocId }),
      );
      if (result.code === 'ACCEPTED') assertOwner(result.job);
      return result;
    },
    async change(id: string, patch: PatchDocumentMetadataRequest) {
      const path = 'sync/documents/' + encodeURIComponent(id) + '/metadata';
      const { ack } = await request(
        session,
        path,
        z.object({ ack: SyncPushAckSchema }),
        PatchDocumentMetadataRequestSchema.parse(patch),
        'PATCH',
      );
      if (ack.id !== id) throw new Error('文档更改未获确认');
    },
    async remove(doc: CloudDocument) {
      assertOwner(doc);
      const item = SyncPushDocSchema.parse({ ...doc, baseVersion: doc.version, deleted: true });
      const result = await request(session, 'sync/push', SyncPushResponseSchema, {
        docs: [item],
        deviceId: session.device.id,
      });
      if (result.conflicts.length) throw new Error('文档已被修改，请刷新后再删除');
      if (result.synced[0]?.id !== doc.id)
        throw new Error(result.rejected[0]?.message ?? '移入回收站未获确认');
    },
    async restore(id: string) {
      const { restored } = await request(session, 'sync/restore', RestoreDocumentsResponseSchema, {
        ids: [id],
      });
      if (restored[0]?.id !== id) throw new Error('已超过保留期或文档不存在');
    },
    async asset(hash: string) {
      return request(
        session,
        'blobs/' + encodeURIComponent(hash) + '/download-url',
        BlobDownloadUrlResponseSchema,
      );
    },
  };
}

export type MobileClient = ReturnType<typeof mobileClient>;
