import { describe, expect, it } from 'vitest';
import { createAppError, err, ok, resolveEffectiveSyncPolicy } from './index.js';

describe('@clipopo/shared', () => {
  it('resolves inherited sync policy against type defaults', () => {
    expect(resolveEffectiveSyncPolicy('inherit', 'local_only')).toBe('local_only');
    expect(resolveEffectiveSyncPolicy('inherit', 'cloud_sync')).toBe('cloud_sync');
    expect(resolveEffectiveSyncPolicy('cloud_sync', 'local_only')).toBe('cloud_sync');
    expect(resolveEffectiveSyncPolicy('local_only', 'cloud_sync')).toBe('local_only');
  });

  it('constructs ok and err Result values', () => {
    expect(ok(42)).toEqual({ ok: true, value: 42 });
    const failure = err(createAppError('NOT_FOUND', 'missing'));
    expect(failure.ok).toBe(false);
    if (!failure.ok) {
      expect(failure.error.code).toBe('NOT_FOUND');
    }
  });
});
