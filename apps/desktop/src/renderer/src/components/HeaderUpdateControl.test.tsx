// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HeaderUpdateView } from '../hooks/useAppUpdate.js';
import { HeaderUpdateControl } from './HeaderUpdateControl.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  vi.unstubAllGlobals();
});

function makeView(overrides: Partial<HeaderUpdateView>): HeaderUpdateView {
  return {
    phase: 'ready',
    version: '0.1.4',
    notes: '更新说明',
    progress: 100,
    transferredBytes: 100 * 1024 * 1024,
    totalBytes: 100 * 1024 * 1024,
    installStage: null,
    canAutoInstall: true,
    ...overrides,
  };
}

describe('HeaderUpdateControl', () => {
  it('renders determinate circular progress and accessible byte label while downloading', () => {
    act(() => {
      root.render(
        <HeaderUpdateControl
          view={makeView({
            phase: 'downloading',
            progress: 42,
            transferredBytes: 116 * 1024 * 1024,
            totalBytes: 276 * 1024 * 1024,
          })}
          onApplyUpdate={vi.fn()}
        />,
      );
    });

    const status = host.querySelector('[role="status"]');
    expect(status?.getAttribute('aria-label')).toBe('正在下载更新 v0.1.4 · 42% (116 MB / 276 MB)');
    expect(status?.textContent).toContain('42%');
    expect(status?.querySelector('svg')).not.toBeNull();
  });

  it('renders verifying and extracting status pills', () => {
    act(() => {
      root.render(
        <HeaderUpdateControl
          view={makeView({ phase: 'verifying', progress: null })}
          onApplyUpdate={vi.fn()}
        />,
      );
    });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('校验中');

    act(() => {
      root.render(
        <HeaderUpdateControl
          view={makeView({ phase: 'extracting', progress: null })}
          onApplyUpdate={vi.fn()}
        />,
      );
    });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('解压中');
  });

  it('renders clickable ready button and invokes callback', () => {
    const onApply = vi.fn();
    act(() => {
      root.render(
        <HeaderUpdateControl view={makeView({ phase: 'ready' })} onApplyUpdate={onApply} />,
      );
    });

    const btn = host.querySelector('button');
    expect(btn?.getAttribute('aria-label')).toBe('更新 v0.1.4');
    act(() => {
      btn?.click();
    });
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it('renders installing preparing percentage and restarting label with disabled busy button', () => {
    act(() => {
      root.render(
        <HeaderUpdateControl
          view={makeView({
            phase: 'installing',
            installStage: 'preparing',
            progress: 68,
          })}
          applyingUpdate
          onApplyUpdate={vi.fn()}
        />,
      );
    });

    const preparingBtn = host.querySelector('button');
    expect(preparingBtn?.disabled).toBe(true);
    expect(preparingBtn?.getAttribute('aria-busy')).toBe('true');
    expect(preparingBtn?.getAttribute('aria-label')).toBe('正在准备安装更新 v0.1.4 · 68%');
    expect(preparingBtn?.textContent).toContain('准备安装 · 68%');

    act(() => {
      root.render(
        <HeaderUpdateControl
          view={makeView({
            phase: 'installing',
            installStage: 'restarting',
            progress: 100,
          })}
          applyingUpdate
          onApplyUpdate={vi.fn()}
        />,
      );
    });

    const restartingBtn = host.querySelector('button');
    expect(restartingBtn?.getAttribute('aria-label')).toBe('正在重启并安装更新 v0.1.4');
    expect(restartingBtn?.textContent).toContain('正在重启...');
  });

  it('hides visual label with sr-only in compact mode while keeping accessible text', () => {
    act(() => {
      root.render(
        <HeaderUpdateControl
          compact
          view={makeView({ phase: 'downloading', progress: 50 })}
          onApplyUpdate={vi.fn()}
        />,
      );
    });
    const label = host.querySelector('.sr-only');
    expect(label?.textContent).toBe('50%');
  });
});
