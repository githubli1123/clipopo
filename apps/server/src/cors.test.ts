import { describe, expect, it } from 'vitest';
import { resolveAllowedOrigin } from './cors.js';

describe('resolveAllowedOrigin', () => {
  it('allows localhost and browser extensions in non-production when allowlist is unset', () => {
    expect(resolveAllowedOrigin('http://localhost:5173', { nodeEnv: 'development' })).toBe(
      'http://localhost:5173',
    );
    expect(resolveAllowedOrigin('http://127.0.0.1:8080', { nodeEnv: 'development' })).toBe(
      'http://127.0.0.1:8080',
    );
    expect(
      resolveAllowedOrigin('chrome-extension://abcdefghijklmnop', { nodeEnv: 'development' }),
    ).toBe('chrome-extension://abcdefghijklmnop');
    expect(resolveAllowedOrigin('https://evil.example', { nodeEnv: 'development' })).toBeNull();
  });

  it('fails closed in production when allowlist is unset', () => {
    expect(resolveAllowedOrigin('http://localhost:5173', { nodeEnv: 'production' })).toBeNull();
    expect(resolveAllowedOrigin('https://app.clipopo.com', { nodeEnv: 'production' })).toBeNull();
  });

  it('enforces explicit allowlist and wildcard when configured', () => {
    const restricted = {
      nodeEnv: 'production',
      allowedOrigins: ['https://app.clipopo.com', 'chrome-extension://ext123'],
    };
    expect(resolveAllowedOrigin('https://app.clipopo.com', restricted)).toBe(
      'https://app.clipopo.com',
    );
    expect(resolveAllowedOrigin('chrome-extension://ext123', restricted)).toBe(
      'chrome-extension://ext123',
    );
    expect(resolveAllowedOrigin('http://localhost:5173', restricted)).toBeNull();

    expect(
      resolveAllowedOrigin('https://any.example', {
        nodeEnv: 'production',
        allowedOrigins: ['*'],
      }),
    ).toBe('*');
  });
});
