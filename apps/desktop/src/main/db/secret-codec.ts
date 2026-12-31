import type { LoggerPort } from '@clipopo/core';

export const ENC_SECRET_PREFIX = 'enc:v1:';
export const PLAIN_SECRET_PREFIX = 'plain:';

export interface SecretCodec {
  encrypt(plain: string): string;
  decrypt(stored: string): string | null;
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export function createPlainSecretCodec(): SecretCodec {
  return {
    encrypt(plain: string): string {
      return PLAIN_SECRET_PREFIX + plain;
    },
    decrypt(stored: string): string | null {
      if (stored.startsWith(ENC_SECRET_PREFIX)) {
        return null;
      }
      if (stored.startsWith(PLAIN_SECRET_PREFIX)) {
        return stored.slice(PLAIN_SECRET_PREFIX.length);
      }
      return null;
    },
  };
}

export function createElectronSafeStorageCodec(
  safeStorage: SafeStorageLike,
  logger?: LoggerPort,
): SecretCodec {
  let warnedPlaintextFallback = false;

  return {
    encrypt(plain: string): string {
      if (safeStorage.isEncryptionAvailable()) {
        const cipher = safeStorage.encryptString(plain);
        return `${ENC_SECRET_PREFIX}${cipher.toString('base64')}`;
      }
      if (!warnedPlaintextFallback) {
        warnedPlaintextFallback = true;
        logger?.warn('Electron safeStorage unavailable; falling back to plaintext token storage');
      }
      return `${PLAIN_SECRET_PREFIX}${plain}`;
    },

    decrypt(stored: string): string | null {
      if (stored.startsWith(ENC_SECRET_PREFIX)) {
        if (!safeStorage.isEncryptionAvailable()) {
          logger?.warn('Electron safeStorage unavailable to decrypt stored session token');
          return null;
        }
        try {
          const payload = stored.slice(ENC_SECRET_PREFIX.length);
          const buf = Buffer.from(payload, 'base64');
          return safeStorage.decryptString(buf);
        } catch (error: unknown) {
          logger?.warn('failed to decrypt stored session token', { error });
          return null;
        }
      }
      if (stored.startsWith(PLAIN_SECRET_PREFIX)) {
        return stored.slice(PLAIN_SECRET_PREFIX.length);
      }
      return null;
    },
  };
}
