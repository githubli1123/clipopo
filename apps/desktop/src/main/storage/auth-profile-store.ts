import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createPlainSecretCodec, type SecretCodec } from '../db/secret-codec.js';

const MAX_SAVED_PROFILES = 20;

export interface SavedAuthProfile {
  readonly id: string;
  readonly serverUrl: string;
  readonly email: string;
  readonly deviceName: string;
  readonly hasSavedPassword: boolean;
  readonly lastUsedAt: string;
}

export interface SavedAuthProfileCredentials {
  readonly id: string;
  readonly serverUrl: string;
  readonly email: string;
  readonly deviceName: string;
  readonly password: string | null;
}

export interface SaveAuthProfileInput {
  readonly serverUrl: string;
  readonly email: string;
  readonly deviceName: string;
  readonly password?: string;
  readonly rememberPassword?: boolean;
}

interface StoredAuthProfileRecord {
  readonly id: string;
  readonly serverUrl: string;
  readonly email: string;
  readonly deviceName: string;
  readonly encryptedPassword?: string;
  readonly lastUsedAt: string;
}

export function normalizeAuthServerUrl(serverUrl: string): string {
  const trimmed = serverUrl.trim();
  if (!trimmed) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin.toLowerCase()}${path === '/' ? '' : path}`;
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
}

export function buildAuthProfileId(serverUrl: string, email: string): string {
  return `${normalizeAuthServerUrl(serverUrl)}|${email.trim().toLowerCase()}`;
}

function isStoredRecord(raw: unknown): raw is StoredAuthProfileRecord {
  if (!raw || typeof raw !== 'object') {
    return false;
  }
  const r = raw as Record<string, unknown>;
  return (
    typeof r['id'] === 'string' &&
    r['id'].length > 0 &&
    typeof r['serverUrl'] === 'string' &&
    r['serverUrl'].length > 0 &&
    typeof r['email'] === 'string' &&
    r['email'].length > 0 &&
    typeof r['deviceName'] === 'string' &&
    r['deviceName'].length > 0 &&
    typeof r['lastUsedAt'] === 'string' &&
    r['lastUsedAt'].length > 0 &&
    (r['encryptedPassword'] === undefined || typeof r['encryptedPassword'] === 'string')
  );
}

export class AuthProfileStore {
  constructor(
    private readonly filePath: string,
    private readonly secretCodec: SecretCodec = createPlainSecretCodec(),
  ) {}

  private readEntries(): StoredAuthProfileRecord[] {
    if (!existsSync(this.filePath)) {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed.filter(isStoredRecord);
    } catch {
      return [];
    }
  }

  private writeEntries(entries: readonly StoredAuthProfileRecord[]): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmpPath = `${this.filePath}.tmp-${randomUUID()}`;
    try {
      writeFileSync(tmpPath, `${JSON.stringify(entries, null, 2)}\n`, 'utf8');
      renameSync(tmpPath, this.filePath);
    } catch (error: unknown) {
      rmSync(tmpPath, { force: true });
      throw error;
    }
  }

  private toPublicProfile(record: StoredAuthProfileRecord): SavedAuthProfile {
    const decrypted = record.encryptedPassword
      ? this.secretCodec.decrypt(record.encryptedPassword)
      : null;
    return {
      id: record.id,
      serverUrl: record.serverUrl,
      email: record.email,
      deviceName: record.deviceName,
      hasSavedPassword: typeof decrypted === 'string' && decrypted.length > 0,
      lastUsedAt: record.lastUsedAt,
    };
  }

  list(): SavedAuthProfile[] {
    return this.readEntries()
      .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt))
      .map((entry) => this.toPublicProfile(entry));
  }

  save(input: SaveAuthProfileInput): SavedAuthProfile {
    const normalizedServerUrl = normalizeAuthServerUrl(input.serverUrl) || input.serverUrl.trim();
    const email = input.email.trim();
    const deviceName = input.deviceName.trim() || 'Desktop Device';
    const id = buildAuthProfileId(normalizedServerUrl, email);
    const existing = this.readEntries().filter((entry) => entry.id !== id);

    const encryptedPassword =
      input.rememberPassword !== false && input.password
        ? this.secretCodec.encrypt(input.password)
        : undefined;

    const nextRecord: StoredAuthProfileRecord = {
      id,
      serverUrl: normalizedServerUrl,
      email,
      deviceName,
      ...(encryptedPassword ? { encryptedPassword } : {}),
      lastUsedAt: new Date().toISOString(),
    };

    const updated = [nextRecord, ...existing].slice(0, MAX_SAVED_PROFILES);
    this.writeEntries(updated);
    return this.toPublicProfile(nextRecord);
  }

  getCredentials(profileId: string): SavedAuthProfileCredentials | null {
    const match = this.readEntries().find((entry) => entry.id === profileId);
    if (!match) {
      return null;
    }
    const password = match.encryptedPassword
      ? this.secretCodec.decrypt(match.encryptedPassword)
      : null;
    return {
      id: match.id,
      serverUrl: match.serverUrl,
      email: match.email,
      deviceName: match.deviceName,
      password: password && password.length > 0 ? password : null,
    };
  }

  remove(profileId: string): boolean {
    const entries = this.readEntries();
    const next = entries.filter((entry) => entry.id !== profileId);
    if (next.length === entries.length) {
      return false;
    }
    this.writeEntries(next);
    return true;
  }
}
