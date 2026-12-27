// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { defaultAppearance } from '../../appearance/preferences.js';
import { AppearanceSettings } from './AppearanceSettings.js';

it('changes each local preference without remounting the selected control and restores defaults', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  function Harness() {
    const [settings, setSettings] = useState(defaultAppearance);
    return (
      <AppearanceSettings
        appearance={settings}
        onAppearanceChange={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
      />
    );
  }
  try {
    act(() => root.render(<Harness />));
    const option = (group: string, index: number) => {
      const input = host.querySelectorAll<HTMLInputElement>('[aria-label="' + group + '"] input')[
        index
      ];
      if (!input) throw new Error('Missing option ' + group);
      return input;
    };
    expect(option('主题', 2).checked).toBe(true);
    const dark = option('主题', 1);
    dark.focus();
    act(() => dark.click());
    expect(dark.checked).toBe(true);
    expect(document.activeElement).toBe(dark);
    act(() => option('界面密度', 0).click());
    act(() => option('阅读宽度', 1).click());
    const selects = Array.from(host.querySelectorAll('select'));
    for (const select of selects) {
      act(() => {
        select.selectedIndex = select.options.length - 1;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    const switches = Array.from(host.querySelectorAll<HTMLButtonElement>('[role=switch]'));
    for (const el of switches) act(() => el.click());
    expect(selects.map((el) => el.value)).toEqual(['20', '2']);
    expect(switches.map((el) => el.getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'true',
    ]);
    expect(option('界面密度', 0).checked).toBe(true);
    expect(option('阅读宽度', 1).checked).toBe(true);
    act(() =>
      Array.from(host.querySelectorAll('button'))
        .find((item) => item.textContent === '恢复默认外观')
        ?.click(),
    );
    expect(option('主题', 2).checked).toBe(true);
    expect(selects.map((el) => el.value)).toEqual(['15', '1.75']);
    expect(switches.map((el) => el.getAttribute('aria-checked'))).toEqual([
      'true',
      'true',
      'false',
    ]);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
