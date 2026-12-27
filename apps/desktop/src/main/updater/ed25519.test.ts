import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BUILTIN_RELEASE_PUBLIC_KEYS, verifyManifestSignature } from './ed25519.js';

describe('ed25519 manifest signature verifier', () => {
  it('accepts valid signatures and rejects tampered payloads or wrong keys', () => {
    const pairA = generateKeyPairSync('ed25519');
    const pairB = generateKeyPairSync('ed25519');
    const pubA = pairA.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
    const pubB = pairB.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

    const manifestRaw = '{"version":"0.1.1","releasedAt":"2026-12-27T12:00:00Z","assets":{}}\n';
    const sig = sign(null, Buffer.from(manifestRaw, 'utf8'), pairA.privateKey).toString('base64');

    expect(verifyManifestSignature(manifestRaw, sig, [pubA])).toBe(true);
    expect(verifyManifestSignature(manifestRaw.trim(), sig, [pubA])).toBe(false);
    expect(verifyManifestSignature(manifestRaw, sig, [pubB])).toBe(false);
    expect(verifyManifestSignature(manifestRaw, 'bad-sig', [pubA])).toBe(false);
    expect(verifyManifestSignature(manifestRaw, sig, [])).toBe(false);
  });

  it('ships with a valid built-in Ed25519 public key', () => {
    expect(BUILTIN_RELEASE_PUBLIC_KEYS.length).toBeGreaterThan(0);
    expect(BUILTIN_RELEASE_PUBLIC_KEYS[0]).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });
});
