import { rmSync } from 'node:fs';
import { createAppError, err, VideoClipSettingsSchema, type ClaimedClipJob } from '@clipopo/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { executeVideo } from '../clip/execute-video.js';
import { RunnerClient } from '../sync/runner-client.js';
import { createDevice, user } from '../sync/test-device.js';
import { testDocumentWriter } from '../test-document-writer.js';
import { RemoteVideoRunner } from './remote-video-runner.js';

const page = vi.hoisted(() => ({
  status: 200,
  url: 'https://www.douyin.com/video/123456789',
  gate: 'login_wall',
  title: '请先登录',
  create: vi.fn(),
  show: vi.fn(),
  focus: vi.fn(),
  challengeRecovery: vi.fn(),
  destroy: vi.fn(),
}));
vi.mock('electron', () => ({
  BrowserWindow: class {
    constructor(options: unknown) {
      page.create(options);
    }
    webContents = {
      id: 1,
      on: (name: string, handler: (event: unknown, url: string, status: number) => void) => {
        if (name === 'did-navigate') handler({}, page.url, page.status);
      },
      getURL: () => page.url,
      getTitle: () => page.title,
      executeJavaScript: (script: string) =>
        Promise.resolve(script.startsWith('Boolean(') ? true : { gate: { kind: page.gate } }),
    };
    loadURL = () => Promise.resolve();
    isDestroyed = () => false;
    setTitle = vi.fn();
    show = page.show;
    focus = page.focus;
    destroy = page.destroy;
  },
}));
vi.mock('../clip/navigation-guard.js', () => ({ installCaptureNavigationGuard: vi.fn() }));
vi.mock('../clip/clip-ua.js', () => ({ applyClipUserAgent: vi.fn() }));
vi.mock('../clip/challenge-recovery.js', () => ({
  recoverFromCapturedChallenge: page.challengeRecovery,
}));
vi.mock('../browser/browser-window-host.js', () => ({ getBrowserTabService: vi.fn() }));
vi.mock('../clip/clip-session.js', () => ({
  ensureClipSession: () => ({ session: {} }),
  registerClipBeforeRequestObserver: () => vi.fn(),
  registerClipResponseHeaderObserver: () => vi.fn(),
  registerClipNetworkLifecycleObserver: () => vi.fn(),
  CLIP_PARTITION: 'test',
}));

let device: ReturnType<typeof createDevice>;
beforeEach(() => {
  vi.clearAllMocks();
  device = createDevice();
});
afterEach(() => {
  device.store.close();
  rmSync(device.root, { recursive: true, force: true });
});

it.each([
  [200, 'login_wall', 'login_required'],
  [200, 'challenge', 'challenge'],
  [401, '', 'login_required'],
  [402, '', 'paywall'],
  [403, '', 'challenge'],
  [429, '', 'challenge'],
] as const)(
  'reports %i %s without showing a window or writing a document',
  async (status, kind, expected) => {
    page.status = status;
    page.gate = kind;
    page.title = status === 200 ? '  请完成验证  ' : '';
    const url = status === 200 ? page.url : 'https://b23.tv/abc';
    const session = user('alice');
    const now = new Date().toISOString();
    const lease = { jobId: 'job', leaseId: 'lease', ownerId: 'device:laptop', expiresAt: now };
    const claimed: ClaimedClipJob = {
      job: {
        id: lease.jobId,
        userId: session.user.id,
        url,
        canonicalUrl: url,
        customInstruction: null,
        targetRunner: 'auto',
        pool: 'video',
        status: 'leased',
        docId: null,
        lease,
        createdAt: now,
        updatedAt: now,
      },
      lease,
      egress: { mode: 'direct', proxyGroup: null },
      checkpoints: [],
    };
    const { store, cas, logger } = device;
    const runner = new RemoteVideoRunner({
      localStore: store,
      casStore: cas,
      logger,
      documents: testDocumentWriter(store),
      ytDlp: {
        dumpMetadata: vi
          .fn()
          .mockResolvedValue(err(createAppError('INTERNAL_ERROR', '无法读取元数据'))),
        downloadVideo: vi.fn(),
        downloadSubtitles: vi.fn(),
      },
      ffmpegService: {
        extractKeyframeAt: vi.fn(),
        extractEmbeddedSubtitle: vi.fn(),
        probeMedia: vi.fn(),
      },
      imageFetcher: { fetchImage: vi.fn() },
      settingsStore: {
        getSettings: () => VideoClipSettingsSchema.parse({}),
        getProxyUrl: () => '',
      },
      transcriptCache: { get: vi.fn(), set: vi.fn() },
      exportNetscapeCookies: () => Promise.resolve(null),
    });
    const send = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        ok: true,
        traceId: 'test-gate',
        value: { job: { ...claimed.job, status: 'waiting_human', gateReason: expected } },
      }),
    );
    const deps = {
      client: new RunnerClient(send),
      cas,
      localStore: store,
      collectVideo: runner.collectForLease.bind(runner),
    };
    await executeVideo(deps, { session, signal: store.workspaceSignal }, claimed);
    expect(page.create.mock.calls[0]?.[0]).toMatchObject({
      show: false,
      webPreferences: { disableDialogs: true },
    });
    expect(page.show).not.toHaveBeenCalled();
    expect(page.focus).not.toHaveBeenCalled();
    expect(page.challengeRecovery).not.toHaveBeenCalled();
    expect(page.destroy).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0]).toMatch(/\/job\/gate$/);
    const body = send.mock.calls[0]![1]?.body;
    if (typeof body !== 'string') throw Error('Expected a JSON gate report');
    expect(JSON.parse(body)).toEqual({
      leaseId: lease.leaseId,
      gateReason: expected,
      title: page.title.trim() || new URL(url).hostname,
    });
  },
);
