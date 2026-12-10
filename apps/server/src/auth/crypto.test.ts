import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { hashPassword, signAccessToken, verifyAccessToken, verifyPassword } from './crypto.js';

const SECRET = 'unit-test-jwt-secret-at-least-32-chars';

describe('server auth crypto', () => {
  it('signs and verifies valid HS256 JWT tokens', () => {
    const now = 1_700_000_000_000;
    const token = signAccessToken(
      { userId: 'u1', email: 'u1@example.com', deviceId: 'd1' },
      SECRET,
      now,
      60,
    );

    const payload = verifyAccessToken(token, SECRET, now + 10_000);
    expect(payload).toMatchObject({
      sub: 'u1',
      email: 'u1@example.com',
      did: 'd1',
    });
  });

  it('rejects expired, tampered, and non-HS256 header tokens', () => {
    const now = 1_700_000_000_000;
    const valid = signAccessToken(
      { userId: 'u1', email: 'u1@example.com', deviceId: 'd1' },
      SECRET,
      now,
      10,
    );

    expect(verifyAccessToken(valid, SECRET, now + 10_000)).toBeNull();

    const parts = valid.split('.');
    const forgedSigToken = `${parts[0]}.${parts[1]}.tampered-sig`;
    expect(verifyAccessToken(forgedSigToken, SECRET, now + 1_000)).toBeNull();

    for (const alg of ['none', 'HS512', 'RS256']) {
      const headerB64 = Buffer.from(JSON.stringify({ alg, typ: 'JWT' })).toString('base64url');
      const signingInput = `${headerB64}.${parts[1]}`;
      const sig = createHmac('sha256', SECRET).update(signingInput).digest('base64url');
      expect(verifyAccessToken(`${signingInput}.${sig}`, SECRET, now + 1_000)).toBeNull();
    }
  });

  it('hashes and verifies scrypt passwords', async () => {
    const stored = await hashPassword('correct-horse-battery');
    expect(await verifyPassword('correct-horse-battery', stored)).toBe(true);
    expect(await verifyPassword('wrong-password', stored)).toBe(false);
    expect(await verifyPassword('correct-horse-battery', 'invalid-format')).toBe(false);
  });
});
