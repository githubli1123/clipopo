import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { LoggerPort } from '@clipopo/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalStore } from './local-store.js';
import {
  createElectronSafeStorageCodec,
  ENC_SECRET_PREFIX,
  PLAIN_SECRET_PREFIX,
  type SafeStorageLike,
} from './secret-codec.js';
import type { DesktopAuthSession } from './types.js';

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'clipopo-secret-'));
  tempDirs.push(dir);
  return join(dir, 'clipopo.db');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function createMockLogger(): { logger: LoggerPort; warn: ReturnType<typeof vi.fn> } {
  const noop = (): void => {};
  const warn = vi.fn();
  const logger: LoggerPort = {
    debug: noop,
    info: noop,
    warn,
    error: noop,
    fatal: noop,
    child: () => logger,
  };
  return { logger, warn };
}

function createMockSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) =>
      Buffer.from(plainText.split('').reverse().join(''), 'utf8'),
    decryptString: (encrypted: Buffer) => encrypted.toString('utf8').split('').reverse().join(''),
  };
}

function createSampleSession(token: string): DesktopAuthSession {
  return {
    serverUrl: 'http://127.0.0.1:8787',
    accessToken: token,
    user: { id: 'u1', email: 'u1@example.com', createdAt: '2026-12-10T00:00:00.000Z' },
    device: {
      id: 'd1',
      userId: 'u1',
      name: 'Win',
      platform: 'desktop_win',
      lastSeenAt: '2026-12-10T00:00:00.000Z',
      createdAt: '2026-12-10T00:00:00.000Z',
    },
  };
}

describe('SecretCodec & LocalStore token encryption', () => {
  it('encrypts accessToken at rest in sqlite and decrypts transparently on read', () => {
    const dbPath = createTempDbPath();
    const codec = createElectronSafeStorageCodec(createMockSafeStorage(true));
    const store = new LocalStore(dbPath, { secretCodec: codec });
    const rawDb = new DatabaseSync(dbPath);
    try {
      const secretJwt = 'super.secret.jwt.token';
      store.setAuthSession(createSampleSession(secretJwt));

      const row = rawDb.prepare("SELECT value FROM kv_state WHERE key = 'auth_session'").get() as
        { value: string } | undefined;
      expect(row).toBeDefined();
      expect(row?.value).not.toContain(secretJwt);
      const parsedRaw = JSON.parse(row?.value ?? '{}') as { accessToken?: string };
      expect(parsedRaw.accessToken?.startsWith(ENC_SECRET_PREFIX)).toBe(true);

      const loaded = store.getAuthSession();
      expect(loaded?.accessToken).toBe(secretJwt);
    } finally {
      rawDb.close();
      store.close();
    }
  });

  it('remains backward-compatible with legacy unencrypted auth_session records', () => {
    const dbPath = createTempDbPath();
    const codec = createElectronSafeStorageCodec(createMockSafeStorage(true));
    const store = new LocalStore(dbPath, { secretCodec: codec });
    const rawDb = new DatabaseSync(dbPath);
    try {
      const legacy = createSampleSession('legacy-plain-token');
      rawDb
        .prepare(
          "INSERT INTO kv_state (key, value, updated_at) VALUES ('auth_session', ?, '2026-12-10T00:00:00.000Z')",
        )
        .run(JSON.stringify(legacy));

      const loaded = store.getAuthSession();
      expect(loaded?.accessToken).toBe('legacy-plain-token');
    } finally {
      rawDb.close();
      store.close();
    }
  });

  it('returns null when encrypted token cannot be decrypted', () => {
    const failingStorage: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(plain, 'utf8'),
      decryptString: () => {
        throw new Error('keychain locked');
      },
    };
    const { logger, warn } = createMockLogger();
    const codec = createElectronSafeStorageCodec(failingStorage, logger);
    const store = new LocalStore(':memory:', { secretCodec: codec });
    try {
      store.setAuthSession(createSampleSession('token-123'));
      expect(store.getAuthSession()).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      store.close();
    }
  });

  it('falls back to plain: prefix with one-time warning when safeStorage is unavailable', () => {
    const { logger, warn } = createMockLogger();
    const codec = createElectronSafeStorageCodec(createMockSafeStorage(false), logger);

    const enc1 = codec.encrypt('tok-a');
    const enc2 = codec.encrypt('tok-b');
    expect(enc1).toBe(`${PLAIN_SECRET_PREFIX}tok-a`);
    expect(enc2).toBe(`${PLAIN_SECRET_PREFIX}tok-b`);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(codec.decrypt(enc1)).toBe('tok-a');
  });
});
