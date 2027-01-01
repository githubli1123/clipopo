import { expect, it } from 'vitest';
import { parseByteRange } from './byte-range.js';

it('parses valid, suffix, clamped, and unsatisfiable byte ranges', () => {
  expect(parseByteRange('bytes=0-3', 10)).toEqual({
    kind: 'range',
    start: 0,
    endInclusive: 3,
  });
  expect(parseByteRange('bytes=4-', 10)).toEqual({
    kind: 'range',
    start: 4,
    endInclusive: 9,
  });
  expect(parseByteRange('bytes=-3', 10)).toEqual({
    kind: 'range',
    start: 7,
    endInclusive: 9,
  });
  expect(parseByteRange('bytes=0-999', 10)).toEqual({
    kind: 'range',
    start: 0,
    endInclusive: 9,
  });
  expect(parseByteRange('bytes=10-12', 10)).toEqual({ kind: 'unsatisfiable' });
  expect(parseByteRange('bytes=-0', 10)).toEqual({ kind: 'unsatisfiable' });
  expect(parseByteRange('bytes=0-1, 3-4', 10)).toEqual({ kind: 'ignored' });
});
