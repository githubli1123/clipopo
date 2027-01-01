// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CopyIcon, InfoIcon, ListIcon, NotePencilIcon } from '@phosphor-icons/react';
import type { ClipEnqueueResult } from '../../../../shared/ipc.js';
import { Button, Dialog, DropdownMenu, IconButton, Input } from './index.js';
import { positionPanel } from './floating.js';
import ComponentGallery from '../../dev/ComponentGallery.js';
import { CaptureModal } from '../CaptureModal.js';
import { HeaderBar } from '../HeaderBar.js';

let host: HTMLDivElement;
let root: Root;
const showPopover = vi.fn();
const hidePopover = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom does not implement the browser's top layer.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  HTMLElement.prototype.showPopover = showPopover;
  HTMLElement.prototype.hidePopover = hidePopover;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function find<T extends HTMLElement = HTMLButtonElement>(
  selector: string,
  base: Element = document.body,
): T {
  const target = base.querySelector<T>(selector);
  if (!target) throw new Error('Missing ' + selector);
  return target;
}
function press(key: string, target = document.activeElement) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  act(() => {
    target?.dispatchEvent(event);
  });
  return event;
}
function fill(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

// Radix defers roving focus, restoration and outside pointer registration.
async function flushMenu() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it('opens the menu at either end, skips disabled items and restores focus before dispatching actions', async () => {
  const last = vi.fn();
  act(() =>
    root.render(
      <StrictMode>
        <DropdownMenu
          label="更多操作"
          groups={[
            [
              { label: '编辑', icon: NotePencilIcon, onSelect: vi.fn() },
              { label: '复制', icon: CopyIcon, onSelect: vi.fn(), disabled: true },
            ],
            [{ label: '目录', icon: ListIcon, checked: true, onSelect: last }],
          ]}
        />
      </StrictMode>,
    ),
  );
  const trigger = find('[aria-haspopup=menu]');
  press('ArrowUp', trigger);
  await flushMenu();
  expect(document.activeElement).toBe(find('[role=menuitemcheckbox][aria-checked=true]'));
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  press('ArrowDown');
  await flushMenu();
  expect(document.activeElement?.textContent).toBe('编辑');
  press('ArrowDown');
  await flushMenu();
  expect(document.activeElement?.textContent).toBe('目录');
  press('Home');
  await flushMenu();
  expect(document.activeElement?.textContent).toBe('编辑');
  press('End');
  await flushMenu();
  act(() => find('[role=menuitemcheckbox]').click());
  await flushMenu();
  expect(last).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(trigger);
  expect(document.querySelector('[role=menu]')).toBeNull();
  press('ArrowDown', trigger);
  await flushMenu();
  expect(document.activeElement?.textContent).toBe('编辑');
  expect(press('Escape').defaultPrevented).toBe(true);
  await flushMenu();
  expect(document.activeElement).toBe(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
});

it('dismisses only the top overlay, preserves external focus, and delegates modal cancellation', async () => {
  const cancel = vi.fn();
  act(() =>
    root.render(
      <Dialog label="设置" onClose={cancel}>
        <Input data-initial-focus label="名称" error="不能为空" />
        <DropdownMenu
          label="操作"
          groups={[[{ label: '编辑', icon: NotePencilIcon, onSelect: vi.fn() }]]}
        />
      </Dialog>,
    ),
  );
  const input = find('input');
  expect(document.activeElement).toBe(input);
  expect(input.getAttribute('aria-describedby')).toBe(find('[role=alert]').id);
  const trigger = find('[aria-haspopup=menu]');
  act(() => trigger.click());
  await flushMenu();
  expect(find('dialog').contains(find('[role=menu]'))).toBe(true);
  press('Escape');
  await flushMenu();
  expect(cancel).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(trigger);
  act(() => trigger.click());
  await flushMenu();
  act(() => input.focus());
  expect(document.activeElement).toBe(input);
  expect(document.querySelector('[role=menu]')).toBeNull();
  act(() => trigger.click());
  await flushMenu();
  act(() => {
    input.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  });
  expect(document.querySelector('[role=menu]')).toBeNull();
  act(() => {
    find('dialog').dispatchEvent(new Event('cancel', { cancelable: true }));
  });
  expect(cancel).toHaveBeenCalledOnce();
});

it('shows a single tooltip after 500ms and dismisses on Escape, scroll or unmount', () => {
  vi.useFakeTimers();
  act(() =>
    root.render(
      <StrictMode>
        <IconButton label="信息" icon={InfoIcon} />
      </StrictMode>,
    ),
  );
  const button = find('button');
  function enter() {
    button.dispatchEvent(new Event('pointerenter'));
  }
  enter();
  vi.advanceTimersByTime(499);
  expect(showPopover).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(showPopover).toHaveBeenCalledOnce();
  expect(press('Escape', button).defaultPrevented).toBe(true);
  expect(hidePopover).toHaveBeenCalledOnce();
  enter();
  window.dispatchEvent(new Event('scroll'));
  vi.advanceTimersByTime(500);
  expect(showPopover).toHaveBeenCalledOnce();
  enter();
  act(() => root.render(null));
  vi.advanceTimersByTime(500);
  expect(showPopover).toHaveBeenCalledOnce();
});

it('flips upward and clamps to the viewport on both horizontal edges', () => {
  const anchor = document.createElement('button');
  const panel = document.createElement('div');
  Object.defineProperties(panel, { offsetWidth: { value: 230 }, offsetHeight: { value: 128 } });
  anchor.getBoundingClientRect = () => new DOMRect(innerWidth - 32, innerHeight - 42, 32, 32);
  positionPanel(anchor, panel, 'center');
  expect(panel.style.left).toBe(innerWidth - 238 + 'px');
  expect(panel.style.top).toBe(innerHeight - 176 + 'px');
  anchor.getBoundingClientRect = () => new DOMRect(0, 0, 32, 32);
  positionPanel(anchor, panel, 'end');
  expect(panel.style.left).toBe('8px');
  expect(panel.style.top).toBe('38px');
});

it('does not fire the main action twice while busy and preserves the label', () => {
  const onClick = vi.fn();
  act(() =>
    root.render(
      <Button busy onClick={onClick}>
        保存
      </Button>,
    ),
  );
  const button = find('button');
  button.click();
  expect(button.disabled).toBe(true);
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect(button.textContent).toContain('保存');
  expect(onClick).not.toHaveBeenCalled();
});

it('isolates the two gallery previews and opens the nonmodal popover in the requested column', () => {
  act(() => root.render(<ComponentGallery />));
  const samples = host.querySelectorAll('section');
  expect(Array.from(samples, (el) => el.style.colorScheme)).toEqual(['light', 'dark']);
  const dark = samples[1]!;
  act(() => find('[role=switch]', dark).click());
  expect(find('[role=switch]').getAttribute('aria-checked')).toBe('true');
  expect(find('[role=switch]', dark).getAttribute('aria-checked')).toBe('false');
  const info = find('[aria-label="文档信息"]', dark);
  act(() => info.click());
  expect(find('[role=dialog]', dark).contains(document.activeElement)).toBe(true);
  press('Escape');
  expect(document.activeElement).toBe(info);
});

function submitCapture() {
  return act(() => {
    find('[type=submit]').click();
    return Promise.resolve();
  });
}

function capture() {
  const props = {
    activeTaskCount: 0,
    onClose: vi.fn(),
    onEnqueueClips: vi.fn<() => Promise<ClipEnqueueResult>>().mockResolvedValue({
      enqueued: [],
      skippedDuplicates: 1,
      duplicates: [],
    }),
    onResolveDuplicate: vi.fn(() => Promise.resolve()),
    onEnqueueVideoUrls: vi
      .fn<() => Promise<ClipEnqueueResult['duplicates'] | null>>()
      .mockResolvedValue(null),
    onCreateNote: vi.fn(() => Promise.resolve(true)),
    onPickAndImportLocalVideos: vi.fn(() => Promise.resolve(true)),
  };
  act(() => root.render(<CaptureModal {...props} />));
  return props;
}

it('keeps the failed group of a mixed submission and retries only those links', async () => {
  const props = capture();
  const video = 'https://www.bilibili.com/video/av170001';
  const input = find<HTMLTextAreaElement>('textarea');
  expect(document.activeElement).toBe(input);
  fill(input, 'https://example.com/page\n' + video);
  await submitCapture();
  expect(props.onEnqueueClips).toHaveBeenCalledWith(['https://example.com/page']);
  expect(props.onEnqueueVideoUrls).toHaveBeenCalledExactlyOnceWith([video]);
  expect(props.onClose).not.toHaveBeenCalled();
  expect(input.value).toBe(video);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  props.onEnqueueVideoUrls.mockResolvedValue([]);
  await submitCapture();
  expect(props.onEnqueueClips).toHaveBeenCalledOnce();
  expect(props.onEnqueueVideoUrls).toHaveBeenNthCalledWith(2, [video]);
  expect(props.onEnqueueVideoUrls).toHaveBeenCalledTimes(2);
  expect(props.onClose).toHaveBeenCalledOnce();
});

it('shows a video duplicate in the same decision dialog as a webpage', async () => {
  const props = capture();
  const video = { url: 'https://www.bilibili.com/video/av170001', docId: 'video' };
  props.onEnqueueVideoUrls.mockResolvedValueOnce([video]);
  fill(find<HTMLTextAreaElement>('textarea'), video.url);
  await submitCapture();
  expect(document.activeElement?.textContent).toContain('打开已有文档');
  await act(() =>
    Promise.resolve(
      [...document.querySelectorAll('button')].find((b) => b.textContent === '另存为新篇')!.click(),
    ),
  );
  expect(props.onResolveDuplicate).toHaveBeenCalledWith(video, 'copy');
  expect(props.onEnqueueClips).not.toHaveBeenCalled();
});

it('preserves independent note and link drafts across tab changes and total failure', async () => {
  const props = capture();
  const text = '分享文案 https://example.com/article';
  props.onEnqueueClips.mockRejectedValue(new Error('连接超时'));
  fill(find<HTMLTextAreaElement>('textarea'), text);
  await submitCapture();
  expect(props.onClose).not.toHaveBeenCalled();
  expect(find('[role="alert"]').textContent).toContain('连接超时');
  act(() => find('input[value=note]').click());
  fill(find<HTMLInputElement>('input[type=text]'), '项目笔记');
  act(() => find('input[value=clip]').click());
  expect(find<HTMLTextAreaElement>('textarea').value).toBe(text);
  act(() => find('input[value=note]').click());
  expect(find<HTMLInputElement>('input[type=text]').value).toBe('项目笔记');
  await submitCapture();
  expect(props.onCreateNote).toHaveBeenCalledWith(expect.objectContaining({ title: '项目笔记' }));
  expect(props.onClose).toHaveBeenCalledOnce();
});

it('opens a cancellable confirmation for the current document before deleting', () => {
  const remove = vi.fn();
  act(() =>
    root.render(
      <HeaderBar
        doc={{
          id: 'one',
          title: '常用链接',
          kind: 'note',
          contentMd: '',
          tags: [],
          sourceUrl: null,
          author: null,
          publishedAt: null,
          clipRule: null,
          wordCount: 0,
          assetHashes: [],
          syncStatus: 'synced',
          syncSeq: 1,
          baseVersion: 0,
          createdAt: '',
          updatedAt: '',
          deletedAt: null,
        }}
        sidebarCollapsed={false}
        inspectorOpen={false}
        wideMode={false}
        editMode={false}
        theme="light"
        onExpandSidebar={vi.fn()}
        onToggleInspector={vi.fn()}
        onToggleWideMode={vi.fn()}
        onToggleEditMode={vi.fn()}
        onToggleTheme={vi.fn()}
        onDeleteDoc={remove}
        onCopyText={vi.fn()}
      />,
    ),
  );
  function open() {
    act(() => find('[aria-haspopup=menu]').click());
    act(() => find('[data-danger=true]').click());
  }
  open();
  expect(find('dialog').textContent).toContain('常用链接');
  expect(document.activeElement?.textContent).toBe('取消');
  act(() => find('[data-initial-focus]').click());
  expect(host.querySelector('dialog')).toBeNull();
  expect(remove).not.toHaveBeenCalled();
  open();
  act(() => find('[data-variant=danger]').click());
  expect(remove).toHaveBeenCalledOnce();
});
