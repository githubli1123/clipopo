import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { EffectiveSyncPolicy } from '@clipopo/shared';
import { createPlainSecretCodec, type SecretCodec } from './secret-codec.js';
import type { CachedRulesState, DesktopAuthSession, LocalBlobMeta, MirrorConfig } from './types.js';

export function asString(val: SQLOutputValue | undefined, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

export function asNullableString(val: SQLOutputValue | undefined): string | null {
  return typeof val === 'string' ? val : null;
}

export function asNumber(val: SQLOutputValue | undefined, fallback = 0): number {
  return typeof val === 'number' ? val : fallback;
}

export function asStringArray(val: SQLOutputValue | undefined): string[] {
  if (typeof val !== 'string') {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(val);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    // Ignore malformed JSON array
  }
  return [];
}

export class LocalStoreKvAndBlobs {
  constructor(
    private readonly db: DatabaseSync,
    private readonly secretCodec: SecretCodec = createPlainSecretCodec(),
  ) {}

  getKv(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM kv_state WHERE key = ?').get(key);
    return row ? asNullableString(row['value']) : null;
  }

  setKv(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO kv_state (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, new Date().toISOString());
  }

  deleteKv(key: string): void {
    this.db.prepare('DELETE FROM kv_state WHERE key = ?').run(key);
  }

  getAuthSession(): DesktopAuthSession | null {
    const raw = this.getKv('auth_session');
    if (!raw) {
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as DesktopAuthSession;
      if (typeof parsed.accessToken !== 'string') {
        return null;
      }
      const decrypted = this.secretCodec.decrypt(parsed.accessToken);
      if (!decrypted) {
        return null;
      }
      return { ...parsed, accessToken: decrypted };
    } catch {
      return null;
    }
  }

  setAuthSession(session: DesktopAuthSession | null): void {
    if (!session) {
      this.deleteKv('auth_session');
      return;
    }
    const stored: DesktopAuthSession = {
      ...session,
      accessToken: this.secretCodec.encrypt(session.accessToken),
    };
    this.setKv('auth_session', JSON.stringify(stored));
  }

  getSyncCursor(userId?: string): number {
    const key = userId ? `sync_cursor:${userId}` : 'sync_cursor';
    const raw = this.getKv(key);
    if (!raw) {
      return 0;
    }
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }

  setSyncCursor(cursor: number, userId?: string): void {
    const key = userId ? `sync_cursor:${userId}` : 'sync_cursor';
    this.setKv(key, String(Math.max(0, Math.floor(cursor))));
  }

  claimLegacySyncCursor(userId: string): void {
    const legacy = this.getKv('sync_cursor');
    if (legacy === null) {
      return;
    }
    const userKey = `sync_cursor:${userId}`;
    if (this.getKv(userKey) === null) {
      this.setKv(userKey, legacy);
    }
    this.deleteKv('sync_cursor');
  }

  getDeviceIdForEmail(email: string): string | null {
    const normalized = email.trim().toLowerCase();
    if (!normalized) {
      return null;
    }
    return this.getKv(`device_id:${normalized}`);
  }

  setDeviceIdForEmail(email: string, deviceId: string): void {
    const normalized = email.trim().toLowerCase();
    if (!normalized || !deviceId.trim()) {
      return;
    }
    this.setKv(`device_id:${normalized}`, deviceId.trim());
  }

  getDefaultSyncPolicy(): EffectiveSyncPolicy {
    const raw = this.getKv('default_sync_policy');
    return raw === 'local_only' ? 'local_only' : 'cloud_sync';
  }

  setDefaultSyncPolicy(policy: EffectiveSyncPolicy): void {
    this.setKv('default_sync_policy', policy);
  }

  getMirrorConfig(): MirrorConfig {
    const raw = this.getKv('mirror_config');
    if (!raw) {
      return { enabled: false, targetDir: '' };
    }
    try {
      const parsed = JSON.parse(raw) as Partial<MirrorConfig>;
      return {
        enabled: Boolean(parsed.enabled),
        targetDir: typeof parsed.targetDir === 'string' ? parsed.targetDir : '',
      };
    } catch {
      return { enabled: false, targetDir: '' };
    }
  }

  setMirrorConfig(config: MirrorConfig): void {
    this.setKv('mirror_config', JSON.stringify(config));
  }

  getCachedRules(): CachedRulesState | null {
    const raw = this.getKv('cached_rules');
    if (!raw) {
      return null;
    }
    try {
      return JSON.parse(raw) as CachedRulesState;
    } catch {
      return null;
    }
  }

  setCachedRules(state: CachedRulesState): void {
    this.setKv('cached_rules', JSON.stringify(state));
  }

  recordBlob(meta: LocalBlobMeta): void {
    this.db
      .prepare(
        `INSERT INTO blobs (hash, byte_size, mime_type, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(hash) DO NOTHING`,
      )
      .run(meta.hash, meta.byteSize, meta.mimeType, meta.createdAt);
  }

  getBlobMeta(hash: string): LocalBlobMeta | null {
    const row = this.db
      .prepare('SELECT hash, byte_size, mime_type, created_at FROM blobs WHERE hash = ?')
      .get(hash.toLowerCase());
    if (!row) {
      return null;
    }
    return {
      hash: asString(row['hash']),
      byteSize: asNumber(row['byte_size']),
      mimeType: asString(row['mime_type'], 'application/octet-stream'),
      createdAt: asString(row['created_at']),
    };
  }

  removeBlobMeta(hash: string): void {
    this.db.prepare('DELETE FROM blobs WHERE hash = ?').run(hash.toLowerCase());
  }

  listAllBlobs(): LocalBlobMeta[] {
    const rows = this.db
      .prepare('SELECT hash, byte_size, mime_type, created_at FROM blobs ORDER BY created_at ASC')
      .all();
    return rows.map((row) => ({
      hash: asString(row['hash']),
      byteSize: asNumber(row['byte_size']),
      mimeType: asString(row['mime_type'], 'application/octet-stream'),
      createdAt: asString(row['created_at']),
    }));
  }
}
