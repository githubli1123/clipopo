// @vitest-environment jsdom
import { VideoClipSettingsSchema } from '@clipopo/shared';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultAppearance } from '../../appearance/preferences.js';
import type { VideoSettingsState } from '../../hooks/useVideoSettings.js';
import { SettingsPage } from './SettingsPage.js';
import { VideoSettingsSection } from './VideoSettingsSection.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  HTMLElement.prototype.showPopover = vi.fn();
  HTMLElement.prototype.hidePopover = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function setValue(el: HTMLInputElement, value: string): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('Phase 5 SettingsPage', () => {
  it('renders grouped navigation, filters settings by search, and protects unsaved mirror changes', async () => {
    const onSetMirrorConfig = vi.fn(() => Promise.resolve(true)).mockResolvedValueOnce(false);
    const onClose = vi.fn();

    act(() =>
      root.render(
        <SettingsPage
          toast={null}
          initialSection="appearance"
          appearance={defaultAppearance}
          onAppearanceChange={vi.fn()}
          authState={null}
          settings={{
            defaultSyncPolicy: 'cloud_sync',
            mirrorEnabled: false,
            mirrorTargetDir: '',
            serverUrl: 'https://api.example.com',
            instanceName: null,
          }}
          authProfiles={[]}
          onClose={onClose}
          onRegister={vi.fn(() => Promise.resolve(true))}
          onLogin={vi.fn(() => Promise.resolve(true))}
          onLoginWithProfile={vi.fn(() => Promise.resolve(true))}
          onDeleteAuthProfile={vi.fn(() => Promise.resolve())}
          onLogout={vi.fn(() => Promise.resolve())}
          onSyncNow={vi.fn(() => Promise.resolve())}
          onSetMirrorConfig={onSetMirrorConfig}
          onPickMirrorDir={vi.fn(() => Promise.resolve(null))}
          onMirrorAll={vi.fn(() => Promise.resolve())}
          onCleanupOrphanBlobs={vi.fn(() => Promise.resolve())}
        />,
      ),
    );

    const nav = host.querySelector('nav[aria-label="设置分类"]');
    expect(nav?.textContent).toContain('偏好设置');
    expect(nav?.textContent).toContain('采集与存储');
    expect(nav?.textContent).toContain('系统');

    const searchInput = host.querySelector<HTMLInputElement>('input[aria-label="搜索设置"]');
    expect(searchInput).not.toBeNull();
    setValue(searchInput!, '代理');
    expect(nav?.textContent).toContain('视频与采集');
    expect(nav?.textContent).not.toContain('工具链');

    setValue(searchInput!, '完全不存在的设置');
    expect(nav?.textContent).toContain('没有匹配的设置项');

    setValue(searchInput!, '');
    const syncBtn = Array.from(nav!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('同步与镜像'),
    );
    act(() => syncBtn?.click());

    const dirInput = host.querySelector<HTMLInputElement>('input[aria-label="镜像目标目录"]');
    expect(dirInput).not.toBeNull();
    setValue(dirInput!, '/Users/demo/notes');

    // Attempt to leave -> guard dialog appears.
    const appearanceBtn = Array.from(nav!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('外观'),
    );
    act(() => appearanceBtn?.click());
    const guardDialog = () =>
      Array.from(host.querySelectorAll('dialog')).find(
        (d) => d.getAttribute('aria-label') === '未保存的更改',
      );
    expect(guardDialog()).toBeDefined();

    // 1. Continue editing keeps current section and draft.
    const continueBtn = Array.from(guardDialog()!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('继续编辑'),
    );
    act(() => continueBtn?.click());
    expect(guardDialog()).toBeUndefined();
    expect(dirInput?.value).toBe('/Users/demo/notes');

    // 2. Discard reverts and navigates.
    act(() => appearanceBtn?.click());
    const discardBtn = Array.from(guardDialog()!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('放弃更改'),
    );
    act(() => discardBtn?.click());
    expect(host.querySelector('h2')?.textContent).toBe('外观');

    // A failed save keeps the draft editable. Retrying succeeds before navigation.
    act(() => syncBtn?.click());
    const dirInput2 = host.querySelector<HTMLInputElement>('input[aria-label="镜像目标目录"]');
    setValue(dirInput2!, '/Users/demo/vault');
    act(() => appearanceBtn?.click());
    const saveBtn = Array.from(guardDialog()!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存更改'),
    );
    await act(async () => {
      saveBtn?.click();
      await Promise.resolve();
    });
    expect(onSetMirrorConfig).toHaveBeenCalledWith({
      enabled: false,
      targetDir: '/Users/demo/vault',
    });
    expect(guardDialog()).toBeUndefined();
    expect(host.querySelector<HTMLInputElement>('[aria-label="镜像目标目录"]')?.value).toBe(
      '/Users/demo/vault',
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('未保存');
    act(() => appearanceBtn?.click());
    await act(async () => {
      Array.from(guardDialog()!.querySelectorAll('button'))
        .find((b) => b.textContent?.includes('保存更改'))
        ?.click();
      await Promise.resolve();
    });
    expect(onSetMirrorConfig).toHaveBeenCalledTimes(2);
    expect(host.querySelector('h2')?.textContent).toBe('外观');
  });

  it('defaults VideoSettingsSection to full_archive, 720p, standard thresholds, and 8080 proxy placeholder', () => {
    const baseState: VideoSettingsState = {
      settings: VideoClipSettingsSchema.parse({}),
      toolOverrides: {},
      proxyUrl: '',
      aiProviders: null,
      toolchain: null,
      transcriptCacheStats: null,
      loading: false,
      probing: false,
      saving: false,
      testingKind: null,
      testResults: {},
      error: null,
      saveAllSettings: vi.fn(() => Promise.resolve(true)),
      reprobeToolchain: vi.fn(() => Promise.resolve()),
      testAiConnection: vi.fn(() => Promise.resolve()),
      clearTranscriptCache: vi.fn(() => Promise.resolve(0)),
    };

    for (const settings of [null, baseState.settings]) {
      act(() => root.render(<VideoSettingsSection state={{ ...baseState, settings }} />));

      const buttons = Array.from(host.querySelectorAll('button'));
      const fullArchiveBtn = buttons.find((b) => b.textContent?.includes('完整归档'));
      const lightweightBtn = buttons.find((b) => b.textContent?.includes('轻量速存'));
      expect(fullArchiveBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(fullArchiveBtn?.textContent).toContain('默认');
      expect(lightweightBtn?.getAttribute('aria-pressed')).toBe('false');
      expect(lightweightBtn?.textContent).toContain('极速');

      const select = host.querySelector<HTMLSelectElement>('select');
      expect(select?.value).toBe('720p');
      expect(select?.textContent).toContain('720p（推荐 · 省空间）');
      expect(select?.textContent).toContain('1080p（高清）');

      const numberValues = Array.from(
        host.querySelectorAll<HTMLInputElement>('input[type="number"]'),
      ).map((input) => input.value);
      expect(numberValues).toEqual(['500', '30', '3']);

      const proxyInput = host.querySelector<HTMLInputElement>('input[type="text"]');
      expect(proxyInput?.placeholder).toBe('例如：http://127.0.0.1:8080');
    }
  });
});
