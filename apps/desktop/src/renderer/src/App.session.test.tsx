// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from './App.js';

vi.mock('./appearance/bootstrap.js', async () => {
  const { defaultAppearance } = await import('./appearance/preferences.js');
  const snapshot = { theme: 'light', preferences: defaultAppearance };
  return { appearance: { getSnapshot: () => snapshot, subscribe: () => () => undefined } };
});

const server = 'https://cloud.example';
const profile = {
  id: 'saved',
  email: 'alice@example.com',
  deviceName: '电脑',
  serverUrl: server,
  hasSavedPassword: true,
};
function session(id: string | null, serverUrl = server) {
  return {
    authenticated: id !== null,
    user: id ? { id, email: id + '@example.com' } : null,
    device: id ? { name: '电脑' } : null,
    serverUrl,
  };
}
const ok = <T,>(value: T) => ({ ok: true, value });
const empty = {
  totalCount: 0,
  unownedCount: 0,
  localOnlyCount: 0,
  conflictCount: 0,
  pendingRevokeCount: 0,
};
let current: ReturnType<typeof session>;
const doc = () => ({
  id: 'same-id',
  title: current.user?.id + ' 的笔记',
  contentMd: '我的正文',
  tags: [],
  kind: 'note',
  sourceUrl: null,
  wordCount: 4,
  baseVersion: 1,
  syncStatus: 'synced',
  updatedAt: '2026-12-27T10:00:00Z',
});
function createBridge() {
  return {
    getAuthState: vi.fn().mockImplementation(() => Promise.resolve(ok(current))),
    listAuthProfiles: vi.fn().mockResolvedValue(ok([profile])),
    login: vi.fn(),
    register: vi.fn(),
    loginWithProfile: vi.fn().mockImplementation(() => {
      current = session('alice');
      return Promise.resolve(ok(current));
    }),
    logout: vi.fn().mockImplementation(() => {
      current = session(null);
      return Promise.resolve(ok({ accepted: true }));
    }),
    getLegacyLocalDataSummary: vi.fn().mockResolvedValue(ok(empty)),
    exportMarkdown: vi.fn(),
    importMarkdown: vi.fn(),
    clearLegacyLocalData: vi.fn(),
    listDocs: vi.fn().mockImplementation(() => Promise.resolve(ok([doc()]))),
    getDoc: vi.fn().mockImplementation(() => Promise.resolve(ok(doc()))),
    updateDoc: vi.fn().mockResolvedValue({ ok: false, error: { message: '未保存' } }),
    listClipTasks: vi.fn().mockResolvedValue(ok([])),
    onClipQueueUpdate: vi.fn(() => vi.fn()),
    listVideoJobs: vi.fn().mockResolvedValue(ok([])),
    onVideoQueueUpdate: vi.fn(() => vi.fn()),
    getSettings: vi.fn().mockResolvedValue(ok({ serverUrl: server })),
    getSyncStatus: vi.fn().mockResolvedValue(ok({ state: 'idle' })),
    getVideoSettings: vi.fn().mockResolvedValue(ok({})),
    getTranscriptCacheStats: vi.fn().mockResolvedValue(ok({})),
    probeVideoToolchain: vi.fn().mockResolvedValue(ok({})),
  };
}

let root: Root;
let host: HTMLDivElement;
let bridge: ReturnType<typeof createBridge>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('innerWidth', 1200);
  current = session(null);
  bridge = createBridge();
  vi.stubGlobal('clipopoBridge', bridge);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = () => act(() => Promise.resolve(root.render(<App />)));
function button(label: string) {
  const el = [...host.querySelectorAll('button')].find(
    (item) => item.textContent === label || item.getAttribute('aria-label') === label,
  );
  if (!el) throw new Error('Missing button ' + label);
  return el;
}
const click = (label: string) => act(() => Promise.resolve(button(label).click()));
function field(selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  act(() => {
    Object.getOwnPropertyDescriptor(
      input instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype,
      'value',
    )!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
}

it('opens no library or queue while restoring, on failure, or when signed out', async () => {
  vi.useFakeTimers();
  const deferred = Promise.withResolvers<unknown>();
  bridge.getAuthState.mockReturnValueOnce(deferred.promise);
  await render();
  expect(host.textContent).toContain('正在读取登录状态');
  expect(host.querySelector('form, aside')).toBeNull();
  await act(async () => {
    deferred.resolve({ ok: false, error: { message: '读取凭据失败' } });
    await deferred.promise;
  });
  expect(host.querySelector('[role=alert]')?.textContent).toContain('读取凭据失败');
  await click('重新读取登录状态');
  expect(host.textContent).toContain('登录并同步');
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, shiftKey: true }));
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(host.querySelector('aside, dialog')).toBeNull();
  expect(host.textContent).not.toMatch(/导入文件|导出 Markdown|采集 \/ 新建/);
  expect(bridge.getAuthState).toHaveBeenCalledTimes(2);
  for (const method of [
    bridge.listDocs,
    bridge.getDoc,
    bridge.getSyncStatus,
    bridge.listClipTasks,
    bridge.listVideoJobs,
    bridge.onClipQueueUpdate,
    bridge.onVideoQueueUpdate,
  ]) {
    expect(method).not.toHaveBeenCalled();
  }
});

it('retains the form on login failure, clears credentials on a server change and submits registration once', async () => {
  await render();
  const password = field('[type=password]', 'do-not-forward');
  await click('填入');
  expect(password.value).toBe('');
  expect(document.activeElement).toBe(password);
  field('[type=password]', 'my-password');
  bridge.login.mockResolvedValueOnce({ ok: false, error: { message: '密码错误' } });
  await click('登录并同步');
  expect(host.textContent).toContain('密码错误');
  expect(password.value).toBe('my-password');
  field('[type=url]', 'https://other.example');
  expect(password.value).toBe('');
  act(() => host.querySelector<HTMLInputElement>('[value=register]')!.click());
  field('[type=password]', 'new-password');
  field('[placeholder="服务器要求邀请时填写"]', ' invite ');
  act(() => host.querySelector<HTMLButtonElement>('[role=switch]')!.click());
  const event = new KeyboardEvent('keydown', {
    key: 'Enter',
    isComposing: true,
    bubbles: true,
    cancelable: true,
  });
  password.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  const deferred = Promise.withResolvers<unknown>();
  bridge.register.mockReturnValueOnce(deferred.promise);
  await click('注册并连接');
  expect(button('一键登录').disabled).toBe(true);
  await click('注册并连接');
  expect(bridge.register).toHaveBeenCalledExactlyOnceWith({
    serverUrl: 'https://other.example',
    deviceName: '电脑',
    email: profile.email,
    password: 'new-password',
    inviteCode: 'invite',
    rememberPassword: false,
  });
  await act(async () => {
    current = session('new', 'https://other.example');
    deferred.resolve(ok(current));
    await deferred.promise;
  });
  expect(host.textContent).toContain('new 的笔记');
});

it('keeps legacy documents until a verified export is explicitly confirmed', async () => {
  bridge.getLegacyLocalDataSummary.mockResolvedValueOnce(
    ok({ ...empty, totalCount: 1, unownedCount: 1 }),
  );
  bridge.exportMarkdown
    .mockResolvedValueOnce({ ok: false, error: { message: '备份失败' } })
    .mockResolvedValue(
      ok({
        targetDir: '/backups',
        exportedCount: 1,
        assetCount: 2,
        exportedDocIds: ['private'],
      }),
    );
  bridge.clearLegacyLocalData.mockResolvedValue(ok({ deletedDocCount: 1, freedBytes: 0 }));
  await render();
  expect(host.textContent).toContain('检测到 1 篇旧版本地文档');
  await click('导出备份并清理...');
  expect(host.textContent).toContain('备份失败');
  expect(host.querySelector('dialog')).toBeNull();
  await click('导出备份并清理...');
  expect(document.activeElement).toBe(button('暂不清空'));
  await click('暂不清空');
  expect(bridge.clearLegacyLocalData).not.toHaveBeenCalled();
  await click('导出备份并清理...');
  expect(bridge.exportMarkdown).toHaveBeenLastCalledWith({ scope: 'legacy_local' });
  await click('确认清空旧本地记录');
  expect(bridge.clearLegacyLocalData).toHaveBeenCalledExactlyOnceWith({
    verifiedTargetDir: '/backups',
    exportedDocIds: ['private'],
  });
  expect(host.textContent).toContain('已清空 1 篇旧本地记录');
  expect(bridge.importMarkdown).not.toHaveBeenCalled();
  expect(bridge.listDocs).not.toHaveBeenCalled();
});

it('restores cached reading offline and removes the workspace immediately on logout', async () => {
  current = session('alice');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  await render();
  expect(host.textContent).toContain('我的正文');
  expect(host.textContent).toContain('当前只读');
  expect(button('编辑').disabled).toBe(true);
  await click('设置');
  await click('账号alice@example.com');
  await click('退出登录');
  expect(host.querySelector('aside, dialog')).toBeNull();
  expect(host.textContent).not.toContain('我的正文');
  expect(bridge.onClipQueueUpdate.mock.results[0]?.value).toHaveBeenCalledOnce();
  await click('一键登录');
  expect(bridge.loginWithProfile).toHaveBeenCalledExactlyOnceWith(profile.id);
  expect(host.textContent).toContain('我的正文');
  expect(bridge.importMarkdown).not.toHaveBeenCalled();
});

it('guards failed saves before switching, and recovers interrupted drafts only for their own account and server', async () => {
  vi.useFakeTimers();
  const writeText = vi.fn().mockResolvedValue(undefined);
  current = session('alice');
  await render();
  await click('编辑');
  await click('源码视图');
  field('.editor-source-textarea', '未保存的私密草稿');
  await click('设置');
  await click('账号alice@example.com');
  await click('退出登录');
  expect(bridge.logout).not.toHaveBeenCalled();
  expect(host.textContent).toContain('草稿还没保存');
  const poll = (state: typeof current) =>
    act(async () => {
      current = state;
      await vi.advanceTimersByTimeAsync(10_000);
    });
  await poll(session(null));
  expect(host.textContent).not.toContain('未保存的私密草稿');
  expect(host.querySelector('textarea')).toBeNull();
  for (const state of [session('bob'), session('alice', 'https://other.example')]) {
    current = state;
    bridge.loginWithProfile.mockResolvedValueOnce(ok(state));
    await click('一键登录');
    expect(host.textContent).not.toContain('查看草稿');
    await poll(session(null));
  }
  await click('一键登录');
  await click('查看草稿');
  expect(host.querySelector('dialog textarea')?.textContent).toContain('未保存的私密草稿');
  vi.stubGlobal('navigator', { onLine: true, clipboard: { writeText } });
  await click('复制并关闭');
  expect(writeText).toHaveBeenCalledWith('# alice 的笔记\n\n未保存的私密草稿');
  expect(host.textContent).not.toContain('查看草稿');
});

it('removes the previous account before reading the next account, including identical document IDs', async () => {
  current = session('bob');
  await render();
  expect(host.textContent).toContain('bob 的笔记');
  await click('设置');
  await click('账号bob@example.com');
  const login = Promise.withResolvers<unknown>();
  bridge.loginWithProfile.mockReturnValueOnce(login.promise);
  await click('一键切换');
  expect(button('关闭设置').disabled).toBe(true);
  act(() => {
    host.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
  });
  expect(host.querySelector('dialog')).not.toBeNull();
  const docs = Promise.withResolvers<unknown>();
  bridge.listDocs.mockReturnValueOnce(docs.promise);
  await act(async () => {
    current = session('alice');
    login.resolve(ok(current));
    await login.promise;
  });
  expect(host.textContent).not.toContain('bob 的笔记');
  expect(host.textContent).not.toContain('我的正文');
  expect(host.querySelector('dialog')).toBeNull();
  await act(async () => {
    docs.resolve(ok([doc()]));
    await docs.promise;
  });
  expect(host.textContent).toContain('alice 的笔记');
  expect(host.textContent).not.toContain('bob 的笔记');
});
