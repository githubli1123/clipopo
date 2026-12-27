import { describe, expect, it } from 'vitest';
import { compareSemver, isNewerVersion, parseSemver } from './semver.js';

describe('semver', () => {
  it('parses valid semver strings and rejects invalid ones', () => {
    expect(parseSemver('0.1.0')).toEqual({ major: 0, minor: 1, patch: 0, prerelease: [] });
    expect(parseSemver('v1.2.3-beta.1+build.9')).toEqual({
      major: 1,
      minor: 2,
      patch: 3,
      prerelease: ['beta', '1'],
    });
    expect(parseSemver('0.1')).toBeNull();
    expect(parseSemver('latest')).toBeNull();
  });

  it('compares core versions and prereleases correctly', () => {
    expect(isNewerVersion('0.1.1', '0.1.0')).toBe(true);
    expect(isNewerVersion('0.2.0', '0.1.9')).toBe(true);
    expect(isNewerVersion('1.0.0', '0.99.99')).toBe(true);
    expect(isNewerVersion('0.1.0', '0.1.0')).toBe(false);
    expect(isNewerVersion('0.0.9', '0.1.0')).toBe(false);
    expect(isNewerVersion('0.1.0', '0.1.0-beta.1')).toBe(true);
    expect(isNewerVersion('0.1.0-beta.2', '0.1.0-beta.1')).toBe(true);
    expect(isNewerVersion('0.1.0-beta.10', '0.1.0-beta.2')).toBe(true);
    expect(compareSemver('0.1.0-alpha', '0.1.0-beta')).toBeLessThan(0);
    expect(isNewerVersion('invalid', '0.1.0')).toBe(false);
  });
});
