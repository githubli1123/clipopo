import { describe, expect, it } from 'vitest';
import { createRunnerNetworkGuard } from './network-guard.js';

describe('RunnerNetworkGuard', () => {
  it('blocks loopback, metadata, RFC1918, IPv6 private, and single-label Docker hostnames by default', async () => {
    const guard = createRunnerNetworkGuard({
      dnsLookup: () => Promise.resolve([{ address: '93.184.216.34' }]),
    });

    const blocked = [
      'http://127.0.0.1:8788/health',
      'http://localhost:8788/health',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/secret',
      'http://172.16.0.2/internal',
      'http://192.168.1.1/admin',
      'http://[::1]:8788/',
      'http://[fc00::1]/',
      'http://[fe80::1]/',
      'http://server:8788/v1/runner/jobs/claim',
      'http://postgres:5432/',
      'file:///etc/passwd',
      'javascript:alert(1)',
    ];
    for (const url of blocked) {
      expect(await guard.isSafeUrl(url), url).toBe(false);
    }

    expect(await guard.isSafeUrl('https://example.com/article')).toBe(true);
    expect(await guard.isSafeUrl('http://93.184.216.34/pic.png')).toBe(true);
  });

  it('blocks DNS rebinding where a public domain resolves to a private or loopback IP', async () => {
    const guard = createRunnerNetworkGuard({
      dnsLookup: (host) => {
        if (host === 'rebind-loopback.example') return Promise.resolve([{ address: '127.0.0.1' }]);
        if (host === 'rebind-docker.example') return Promise.resolve([{ address: '172.18.0.2' }]);
        if (host === 'rebind-mixed.example') {
          return Promise.resolve([{ address: '93.184.216.34' }, { address: '169.254.169.254' }]);
        }
        return Promise.resolve([{ address: '93.184.216.34' }]);
      },
    });

    expect(await guard.isSafeUrl('https://rebind-loopback.example/a')).toBe(false);
    expect(await guard.isSafeUrl('https://rebind-docker.example/a')).toBe(false);
    expect(await guard.isSafeUrl('https://rebind-mixed.example/a')).toBe(false);
    expect(await guard.isSafeUrl('https://clean.example/a')).toBe(true);
    await expect(guard.assertSafeTargetUrl('https://rebind-docker.example/a')).rejects.toThrow(
      /unsafe or private/i,
    );
  });
});
