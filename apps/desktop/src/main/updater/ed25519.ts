import { createPublicKey, verify } from 'node:crypto';

/**
 * SPKI DER Base64 Ed25519 public keys trusted for verifying releases/latest.json.
 * The matching private key stays offline at ~/.clipopo/release-signing.pem.
 */
export const BUILTIN_RELEASE_PUBLIC_KEYS: readonly string[] = [
  'MCowBQYDK2VwAyEAjjE43ArpAzMWO0fExLhV99VV9rnFY2k4Bc2b0HBUEbg=',
];

export function verifyManifestSignature(
  manifestRaw: string,
  signatureBase64: string,
  publicKeys: readonly string[] = BUILTIN_RELEASE_PUBLIC_KEYS,
): boolean {
  if (!manifestRaw || !signatureBase64.trim() || publicKeys.length === 0) {
    return false;
  }

  let sigBytes: Buffer;
  try {
    sigBytes = Buffer.from(signatureBase64.trim(), 'base64');
  } catch {
    return false;
  }
  if (sigBytes.byteLength !== 64) {
    return false;
  }

  const dataBytes = Buffer.from(manifestRaw, 'utf8');
  for (const keyBase64 of publicKeys) {
    try {
      const publicKey = createPublicKey({
        key: Buffer.from(keyBase64, 'base64'),
        format: 'der',
        type: 'spki',
      });
      if (publicKey.asymmetricKeyType !== 'ed25519') {
        continue;
      }
      if (verify(null, dataBytes, publicKey, sigBytes)) {
        return true;
      }
    } catch {
      // Ignore malformed candidate key and continue checking remaining keys.
    }
  }
  return false;
}
