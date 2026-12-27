import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (/\.(css|tsx)$/.test(entry) && !entry.endsWith('.test.tsx')) {
      results.push(full);
    }
  }
  return results;
}

const source = readFileSync(
  resolve(import.meta.dirname, '../renderer/src/styles/tokens.css'),
  'utf8',
);

const pairs = new Map<string, readonly [string, string]>();
for (const match of source.matchAll(
  /--([a-z-]+):\s*light-dark\(#([\da-f]{6}),\s*#([\da-f]{6})\)/gi,
)) {
  const [, name, light, dark] = match;
  if (name && light && dark) pairs.set(name, [light, dark]);
}

function luminance(rgb: string): number {
  const channel = (offset: number) => {
    const n = Number.parseInt(rgb.slice(offset, offset + 2), 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

const neutral = 'window canvas surface raised subtle hover selected pressed';
const checks: readonly [string, string, number][] = [
  ['text secondary muted', neutral, 4.5],
  ['strong focus', neutral, 3],
  ['on-solid', 'solid', 4.5],
  ['on-accent', 'accent-fill', 4.5],
  ['accent', 'canvas window surface raised subtle hover selected accent-soft', 4.5],
  ['danger', 'canvas window surface raised hover danger-soft', 4.5],
  ['warning', 'canvas surface raised window warning-soft', 4.5],
  ['success', 'canvas surface raised window success-soft', 4.5],
  [
    'code-text syntax-keyword syntax-string syntax-function syntax-number syntax-comment',
    'code-bg',
    4.5,
  ],
  ['text', 'selection match accent-soft danger-soft warning-soft success-soft', 4.5],
  ['accent-fill', 'canvas surface subtle', 3],
];

describe('Clipopo theme contrast', () => {
  it('matches both palettes documented in the global visual specification', () => {
    const spec = readFileSync(
      resolve(import.meta.dirname, '../../../../docs/visual-spec.md'),
      'utf8',
    );
    const rows = spec.matchAll(
      /\|\s*`([a-z-]+)`\s*\|\s*`#([a-f0-9]{6})`\s*\|\s*`#([a-f0-9]{6})`/gi,
    );
    const expected = new Map<string, readonly [string, string]>();
    for (const [, name, light, dark] of rows) {
      if (name && light && dark) expected.set(name, [light.toLowerCase(), dark.toLowerCase()]);
    }
    expect(pairs).toEqual(expected);
  });

  for (const mode of ['light', 'dark'] as const) {
    it('keeps readable controls and text in ' + mode, () => {
      function value(name: string) {
        const color = pairs.get(name)?.[mode === 'light' ? 0 : 1];
        if (!color) throw new Error('Missing theme token ' + name);
        return luminance(color) + 0.05;
      }
      for (const [foreground, background, minimum] of checks) {
        for (const name of foreground.split(' ')) {
          for (const surface of background.split(' ')) {
            const a = value(name);
            const b = value(surface);
            expect(Math.max(a, b) / Math.min(a, b), name + ' on ' + surface).toBeGreaterThanOrEqual(
              minimum,
            );
          }
        }
      }
    });
  }

  it('forbids deprecated CSS aliases and backdrop-filter across renderer sources', () => {
    const rendererRoot = resolve(import.meta.dirname, '../renderer/src');
    const files = collectSourceFiles(rendererRoot);
    const forbidden = /var\(--(?:bg|border|surface-hover)\)|backdrop-filter/i;
    const violations: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      if (forbidden.test(content)) {
        violations.push(file);
      }
    }
    expect(violations).toEqual([]);
  });
});
