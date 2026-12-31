import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ok } from '@clipopo/shared';
import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../shared/ipc.js';
import { ClipQueueService } from './clip/clip-queue-service.js';
import { DocumentMutations } from './document-mutations.js';
import { registerDocAndClipHandlers } from './ipc-docs.js';
import { registerAuthSyncAndSettingsHandlers } from './ipc-sync.js';
import { registerTransferHandlers } from './ipc-transfer.js';
import { AuthProfileStore } from './storage/auth-profile-store.js';
import { ClipJobsClient } from './sync/clip-jobs-client.js';
import { createDevice, user } from './sync/test-device.js';

type Listener = (event: IpcMainInvokeEvent, raw?: unknown) => Promise<unknown>;
const handlers = new Map<string, Listener>();
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, listener: Listener) => handlers.set(channel, listener) },
}));
const invoke = (channel: string, input?: unknown) =>
  handlers.get(channel)!({} as IpcMainInvokeEvent, input);

describe('desktop account boundary', () => {
  let device: ReturnType<typeof createDevice>;
  let profiles: AuthProfileStore;
  let queue: ClipQueueService;
  beforeEach(() => {
    device = createDevice();
    const { root, store, client, cas, engine, mirror, logger } = device;
    profiles = new AuthProfileStore(join(root, 'profiles.json'));
    const documents = new DocumentMutations(store, client, cas, engine, mirror, logger);
    const services = { logger, localStore: store, casStore: cas, documents };
    queue = new ClipQueueService({
      localStore: store,
      client: new ClipJobsClient(),
      runner: {
        verificationFor: () => undefined,
        cancel: vi.fn(),
        start: vi.fn(),
        dispose: vi.fn(),
        resetWorkspace: vi.fn(),
      },
      syncEngine: engine,
      repair: { ...services, imageFetcher: { fetchImage: vi.fn() } },
      onUpdate: vi.fn(),
      onEmbeddedVideo: vi.fn(),
    });
    registerDocAndClipHandlers({ ...services, clipQueue: queue });
    registerAuthSyncAndSettingsHandlers({
      ...services,
      mdMirror: mirror,
      cloudClient: client,
      syncEngine: engine,
      authProfileStore: profiles,
      defaultServerUrl: user('alice').serverUrl,
      instanceName: null,
    });
    registerTransferHandlers(services);
  });
  afterEach(() => {
    handlers.clear();
    queue.dispose();
    device.engine.stop();
    device.store.close();
    rmSync(device.root, { recursive: true, force: true });
  });

  it('blocks document access and Markdown transfer after logout', async () => {
    const { store, root, requests } = device;
    store.createDocument({ id: 'private', kind: 'note', title: 'Alice', contentMd: 'Private' });
    await invoke(IPC_CHANNELS.AUTH_LOGOUT);
    const targetDir = join(root, 'export');
    const denied = { ok: false, error: { code: 'UNAUTHORIZED' } };
    await expect(invoke(IPC_CHANNELS.DOCS_LIST)).resolves.toMatchObject(denied);
    await expect(invoke(IPC_CHANNELS.DOCS_GET, { id: 'private' })).resolves.toMatchObject(denied);
    await expect(invoke(IPC_CHANNELS.DOCS_CREATE_NOTE, { title: 'Draft' })).resolves.toMatchObject(
      denied,
    );
    await expect(invoke(IPC_CHANNELS.SETTINGS_MIRROR_ALL)).resolves.toMatchObject(denied);
    await expect(
      invoke(IPC_CHANNELS.TRANSFER_EXPORT_MARKDOWN, { targetDir }),
    ).resolves.toMatchObject(denied);
    await expect(
      invoke(IPC_CHANNELS.TRANSFER_IMPORT_MARKDOWN, { mode: 'directory', paths: [targetDir] }),
    ).resolves.toMatchObject(denied);
    expect(requests).toHaveLength(0);
  });

  it('stops transfers when the workspace changes while files are being read', async () => {
    const { store, root, requests } = device;
    store.createDocument({ kind: 'note', title: 'Alice', contentMd: 'Private' });
    const file = join(root, 'note.md');
    writeFileSync(file, '# Shared note');
    const exporting = invoke(IPC_CHANNELS.TRANSFER_EXPORT_MARKDOWN, {
      targetDir: join(root, 'export'),
    });
    const importing = invoke(IPC_CHANNELS.TRANSFER_IMPORT_MARKDOWN, {
      mode: 'files',
      paths: [file],
    });
    store.setAuthSession(user('bob'));
    await expect(exporting).resolves.toMatchObject({ ok: false });
    await expect(importing).resolves.toMatchObject({ ok: false });
    expect(store.listDocuments()).toEqual([]);
    expect(requests).toHaveLength(0);
  });

  const login = () =>
    invoke(IPC_CHANNELS.AUTH_LOGIN, {
      email: 'bob@example.com',
      deviceName: 'Desktop',
      password: 'test-password',
    });
  it('keeps the current account when the new profile cannot be saved', async () => {
    vi.spyOn(device.client, 'login').mockResolvedValue(ok(user('bob')));
    vi.spyOn(profiles, 'save').mockImplementation(() => {
      throw new Error('Disk full');
    });
    await expect(login()).resolves.toMatchObject({ ok: false });
    expect(device.store.getAuthSession()?.user.id).toBe('alice');
    expect(device.requests).toHaveLength(0);
  });
  it('does not restore a pending login after logout', async () => {
    vi.spyOn(device.client, 'login').mockResolvedValue(ok(user('bob')));
    const pending = login();
    await invoke(IPC_CHANNELS.AUTH_LOGOUT);
    await expect(pending).resolves.toMatchObject({ ok: false });
    expect(device.store.getAuthSession()).toBeNull();
    expect(profiles.list()).toEqual([]);
  });
});
