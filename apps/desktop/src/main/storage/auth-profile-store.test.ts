import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElectronSafeStorageCodec } from '../db/secret-codec.js';
import { AuthProfileStore, buildAuthProfileId } from './auth-profile-store.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('AuthProfileStore', () => {
  it('only decrypts a saved password on explicit credential lookup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-profiles-'));
    tempDirs.push(dir);
    const decrypt = vi.fn(() => null);
    const store = new AuthProfileStore(join(dir, 'profiles.json'), {
      encrypt: () => 'sealed',
      decrypt,
    });
    const saved = store.save({
      serverUrl: 'https://example.com',
      email: 'test@example.com',
      deviceName: 'test',
      password: 'example',
    });
    expect(store.list()).toEqual([saved]);
    expect(saved.hasSavedPassword).toBe(true);
    expect(decrypt).not.toHaveBeenCalled();
    expect(store.getCredentials(saved.id)?.password).toBeNull();
    expect(decrypt).toHaveBeenCalledOnce();
  });

  it('saves, deduplicates, encrypts passwords, persists within the same profile directory, and supports clearing/removal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-profiles-'));
    tempDirs.push(dir);
    const filePath = join(dir, 'auth-profiles.json');

    const codec = createElectronSafeStorageCodec({
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`sealed:${plain}`, 'utf8'),
      decryptString: (buf) => {
        const str = buf.toString('utf8');
        if (!str.startsWith('sealed:')) {
          throw new Error('corrupt');
        }
        return str.slice('sealed:'.length);
      },
    });

    const instanceLocal = new AuthProfileStore(filePath, codec);
    const instanceCloud = new AuthProfileStore(filePath, codec);

    const savedLocal = instanceLocal.save({
      serverUrl: 'http://127.0.0.1:8788/',
      email: 'Dev@Example.com',
      deviceName: 'Local-Win',
      password: 'secret-local-password',
      rememberPassword: true,
    });
    expect(savedLocal.id).toBe(buildAuthProfileId('http://127.0.0.1:8788', 'dev@example.com'));
    expect(savedLocal.hasSavedPassword).toBe(true);

    // Raw file must not store plaintext password
    const rawJson = readFileSync(filePath, 'utf8');
    expect(rawJson).not.toContain('secret-local-password');
    expect(rawJson).toContain('enc:v1:');

    await new Promise((r) => setTimeout(r, 15));

    instanceCloud.save({
      serverUrl: 'https://notes.example.com/',
      email: 'prod@example.com',
      deviceName: 'Cloud-Win',
      password: 'secret-cloud-password',
      rememberPassword: true,
    });

    // Cross-instance read sees both profiles sorted by most recently used first
    const listed = instanceLocal.list();
    expect(listed.map((p) => p.email)).toEqual(['prod@example.com', 'Dev@Example.com']);
    expect(listed[0]?.hasSavedPassword).toBe(true);
    expect(listed[1]?.hasSavedPassword).toBe(true);
    expect(instanceLocal.getCredentials(listed[0]!.id)?.password).toBe('secret-cloud-password');

    // Saving same profile with rememberPassword: false clears stored password
    const updatedNoPwd = instanceLocal.save({
      serverUrl: 'http://127.0.0.1:8788',
      email: 'dev@example.com',
      deviceName: 'Local-Win-2',
      password: 'ignored',
      rememberPassword: false,
    });
    expect(updatedNoPwd.hasSavedPassword).toBe(false);
    expect(instanceCloud.getCredentials(updatedNoPwd.id)?.password).toBeNull();

    // Remove works cleanly
    expect(instanceCloud.remove(updatedNoPwd.id)).toBe(true);
    expect(instanceCloud.remove(updatedNoPwd.id)).toBe(false);
    expect(instanceLocal.list().map((p) => p.email)).toEqual(['prod@example.com']);
  });

  it('handles missing or malformed profile files gracefully', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clipopo-profiles-bad-'));
    tempDirs.push(dir);
    const filePath = join(dir, 'auth-profiles.json');
    const store = new AuthProfileStore(filePath);

    expect(store.list()).toEqual([]);
    expect(store.getCredentials('missing')).toBeNull();

    writeFileSync(filePath, '{broken json', 'utf8');
    expect(store.list()).toEqual([]);

    const saved = store.save({
      serverUrl: 'http://127.0.0.1:8788',
      email: 'recover@example.com',
      deviceName: 'PC',
      password: 'pw',
    });
    expect(saved.hasSavedPassword).toBe(true);
    expect(store.list()).toHaveLength(1);
  });
});
